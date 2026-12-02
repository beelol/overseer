//! Connection-owned deployment lease. No mutex is held while Store is read.
use anyhow::Result;
use std::sync::Mutex;
use crate::server::ProtoError;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase { Open, Checking(u64), Leased(u64), Committed(u64) }
struct State { phase: Phase, active: usize }
pub struct Gate(Mutex<State>);
pub struct Permit<'a>(&'a Gate);
impl Drop for Permit<'_> { fn drop(&mut self) { self.0.0.lock().unwrap().active -= 1; } }
fn busy() -> anyhow::Error { ProtoError::new("production_busy", "Work is active; deployment is deferred").into() }
fn closed() -> anyhow::Error { ProtoError::new("deployment_in_progress", "An idle deployment is in progress; try again afterward").into() }
fn not_owned() -> anyhow::Error { ProtoError::new("lease_not_owned", "This connection does not own the deployment lease").into() }
/// Deployment admission is independent of the orchestrator's tool-authority
/// table: this local settings snapshot is also needed while a replacement
/// client starts under the lease. It neither starts work nor changes settings.
pub fn read_during_lease(method: &str) -> bool {
    crate::overseer::control::method_class(method) == Some("read")
        || matches!(method, "settings.get" | "client.preferences.get")
}
impl Default for Gate { fn default()->Self {Self(Mutex::new(State {phase:Phase::Open,active:0}))} }
impl Gate {
    pub fn enter(&self)->Result<Permit<'_>> {
        let mut state=self.0.lock().unwrap();
        if state.phase != Phase::Open {return Err(closed());}
        state.active+=1;Ok(Permit(self))
    }
    pub fn prepare(&self, owner:u64, idle:impl FnOnce()->Result<bool>)->Result<()> {
        {
            let mut state=self.0.lock().unwrap();
            if state.phase == Phase::Leased(owner) {return Ok(());}
            if state.phase != Phase::Open {return Err(closed());}
            if state.active!=0 {return Err(busy());}
            state.phase=Phase::Checking(owner);
        }
        let idle=idle();
        let mut state=self.0.lock().unwrap();
        if state.phase!=Phase::Checking(owner) {return Err(not_owned());}
        match idle {
            Ok(true)=>{state.phase=Phase::Leased(owner);Ok(())}
            Ok(false)=>{state.phase=Phase::Open;Err(busy())}
            Err(error)=>{state.phase=Phase::Open;Err(error)}
        }
    }
    pub fn commit(&self, owner:u64, before_exit:impl FnOnce()->Result<()>)->Result<()> {
        let mut state=self.0.lock().unwrap();
        if state.phase!=Phase::Leased(owner) {return Err(not_owned());}
        before_exit()?;
        state.phase=Phase::Committed(owner);Ok(())
    }
    pub fn cancel(&self, owner:u64)->Result<()> {
        let mut state=self.0.lock().unwrap();
        if !matches!(state.phase,Phase::Checking(id)|Phase::Leased(id) if id==owner) {return Err(not_owned());}
        state.phase=Phase::Open;Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn nested_permits_prevent_prepare_until_all_complete() {
        let gate=Gate::default();let one=gate.enter().unwrap();let two=gate.enter().unwrap();
        assert!(gate.prepare(1,||panic!("must refuse before store read")).is_err());drop(one);
        assert!(gate.prepare(1,||Ok(true)).is_err());drop(two);gate.prepare(1,||Ok(true)).unwrap();
        assert!(gate.enter().is_err());gate.cancel(1).unwrap();assert!(gate.enter().is_ok());
    }
    #[test] fn cancelled_check_cannot_overwrite_another_owner() {
        let gate=Gate::default();
        assert!(gate.prepare(1,|| { // Would deadlock if Gate were held across Store query.
            assert!(gate.enter().is_err());assert!(gate.prepare(2,||Ok(true)).is_err());
            gate.cancel(1).unwrap();gate.prepare(2,||Ok(true)).unwrap();Ok(true)
        }).is_err());
        assert!(gate.cancel(1).is_err());gate.commit(2,||Ok(())).unwrap();
        assert!(gate.cancel(2).is_err());assert!(gate.enter().is_err());
    }
    #[test] fn failed_idle_check_reopens_and_cross_connection_commit_refuses() {
        let gate=Gate::default();assert!(gate.prepare(1,||anyhow::bail!("store unavailable")).is_err());
        assert!(gate.enter().is_ok());assert!(gate.prepare(1,||Ok(false)).is_err());
        gate.prepare(1,||Ok(true)).unwrap();assert!(gate.commit(2,||Ok(())).is_err());gate.commit(1,||Ok(())).unwrap();
        assert!(gate.cancel(1).is_err());assert!(gate.enter().is_err());
    }
    #[test] fn failed_shutdown_leaves_lease_cancelable() {
        let gate=Gate::default();
        gate.prepare(1,||Ok(true)).unwrap();
        assert!(gate.commit(2,||panic!("foreign connection cannot retire discovery")).is_err());
        assert!(gate.commit(1,||anyhow::bail!("advertiser still running")).is_err());
        gate.cancel(1).unwrap();
        assert!(gate.enter().is_ok());
    }
    #[test] fn concurrent_admission_and_prepare_are_linearized() {
        let gate=std::sync::Arc::new(Gate::default());let barrier=std::sync::Arc::new(std::sync::Barrier::new(2));
        let other=gate.clone();let ready=barrier.clone();
        let thread=std::thread::spawn(move|| {let permit=other.enter().unwrap();ready.wait();ready.wait();drop(permit);});
        barrier.wait();assert!(gate.prepare(1,||Ok(true)).is_err());barrier.wait();thread.join().unwrap();
        gate.prepare(1,||Ok(true)).unwrap();let other=gate.clone();assert!(std::thread::spawn(move||other.enter().is_err()).join().unwrap());
    }
}
