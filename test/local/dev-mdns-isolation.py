#!/usr/bin/env python3
"""Opt-in macOS proof, never a default suite stage. Build separately first.

python3 test/local/dev-mdns-isolation.py --daemon /private/tmp/.../overseerd \
  --out /private/tmp/overseer-dev-mdns-proof-<unique>

Publishes/resolves ONLY one unique development service. Standard registration is
covered by exact-argv units; authenticated standard/dev boundaries are exercised
separately by the selected gateway tests with OVERSEER_GATEWAY_MDNS=off. No global
standard browse, owner profile, phone, harness, model, build or installation.
"""
import argparse
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import time



def cleanup_owned(processes, advertisers, stop, matches):
    """Never signal an advertiser after an unavailable or changed identity check."""
    errors, remaining, unverified = [], set(), set()

    def error(stage, pid, exception):
        errors.append({'stage': stage, 'pid': pid, 'error': type(exception).__name__})

    def identity(value, stage):
        try:
            return matches(value)
        except Exception as exception:
            error(stage, value['pid'], exception)
            unverified.add(value['pid'])
            return None

    def send(value, sig):
        try:
            os.kill(value['pid'], sig)
            return True
        except ProcessLookupError as exception:
            # ESRCH alone is not an identity observation. A successful negative
            # recheck proves the owned identity disappeared; uncertainty is kept.
            if identity(value, 'signal-race-recheck') is True:
                error('signal-race-still-present', value['pid'], exception)
        except Exception as exception:
            error('signal', value['pid'], exception)
        return False

    for child in reversed(processes):
        try:
            stop(child)
        except Exception as exception:
            error('direct-process-stop', child.pid, exception)
    for value in advertisers.values():
        try:
            if identity(value, 'before-term') is not True or not send(value, signal.SIGTERM):
                continue
            end = time.monotonic() + 2
            state = True
            while time.monotonic() < end:
                state = identity(value, 'after-term')
                if state is not True:
                    break
                time.sleep(.05)
            if state is True and identity(value, 'before-kill') is True:
                send(value, signal.SIGKILL)
        except Exception as exception:
            error('advertiser-cleanup', value['pid'], exception)
            unverified.add(value['pid'])
    for child in processes:
        try:
            if child.poll() is None:
                remaining.add(child.pid)
        except Exception as exception:
            error('direct-process-recheck', child.pid, exception)
            unverified.add(child.pid)
    for value in advertisers.values():
        if identity(value, 'final-advertiser-recheck') is True:
            remaining.add(value['pid'])
    return {'remainingOwnedPids': sorted(remaining), 'unverifiedOwnedPids': sorted(unverified),
            'errors': errors}


def finalize_report(out, root, report, processes, advertisers, stop, matches, files):
    """Always attempt the private result write, even if cleanup itself fails."""
    try:
        report['cleanup'] = cleanup_owned(processes, advertisers, stop, matches)
    except Exception as exception:
        report['cleanup'] = {'remainingOwnedPids': [],
                             'unverifiedOwnedPids': sorted(set(advertisers) | {p.pid for p in processes}),
                             'errors': [{'stage': 'cleanup', 'error': type(exception).__name__}]}
    finally:
        for file in files:
            try:
                file.close()
            except Exception as exception:
                report.setdefault('cleanupErrors', []).append(type(exception).__name__)
        report['cleanup']['privateRootRetained'] = str(root)
        (out / 'result.json').write_text(json.dumps(report, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--daemon', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    daemon = args.daemon.resolve()
    if sys.platform != 'darwin' or not Path('/usr/bin/dns-sd').is_file():
        raise SystemExit('Requires macOS dns-sd; no fallback or runtime started')
    if not str(daemon).startswith('/private/tmp/') or not os.access(daemon, os.X_OK):
        raise SystemExit('Use an executable private-checkout daemon, never the installed daemon')
    out = args.out.absolute()
    if out.parent != Path('/private/tmp') or not out.name.startswith('overseer-dev-mdns-proof-'):
        raise SystemExit('Use a new /private/tmp/overseer-dev-mdns-proof-* output directory')
    out.mkdir(mode=0o700, exist_ok=False)
    root = Path(tempfile.mkdtemp(prefix='ovs-mdns-', dir='/private/tmp'))
    (root / '.overseer-owned-mdns-proof').write_text('private synthetic gateway only\n')
    system = root / 'system'
    system.mkdir()
    home = root / 'dev'
    home.mkdir()
    sock = root / 'dev.sock'
    instance = 'dev-mdns-' + secrets.token_hex(4)
    env = {'HOME': str(system), 'PATH': '/usr/bin:/bin:/usr/sbin:/sbin',
           'TMPDIR': str(root), 'LANG': 'en_US.UTF-8',
           'XDG_CONFIG_HOME': str(system / 'config'), 'XDG_DATA_HOME': str(system / 'data'),
           'OVERSEER_HOME': str(home), 'OVERSEER_SOCKET': str(sock),
           'OVERSEER_INSTANCE': instance, 'OVERSEER_GATEWAY_MDNS': 'on',
           'OVERSEER_GATEWAY_PORT': '0', 'OVERSEER_TEST_AUTO_DISABLED': '1',
           'OVERSEER_CONTINUITY_PROBES': 'off', 'OVERSEER_PUBLIC_STATUS': 'off',
           'OVERSEER_CODEX_PATH': '/nonexistent/disabled',
           'OVERSEER_CLAUDE_PATH': '/nonexistent/disabled',
           'OVERSEER_OPENCODE_PATH': '/nonexistent/disabled',
           'OVERSEER_NOTIFY_COMMAND': '/usr/bin/true'}
    deadline = time.monotonic() + 120
    processes, advertisers, files = [], {}, []
    report = {'instance': instance, 'root': str(root), 'daemon': str(daemon), 'checks': {}}

    def check_deadline():
        if time.monotonic() >= deadline:
            raise TimeoutError('120-second total runtime deadline')
        for file in out.glob('*.log'):
            if file.stat().st_size > 1024 * 1024:
                raise RuntimeError('Owned log exceeded 1 MiB: ' + file.name)

    def spawn(command, label):
        check_deadline()
        log = (out / (label + '.log')).open('wb')
        files.append(log)
        child = subprocess.Popen(command, env=env, stdin=subprocess.DEVNULL,
                                 stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        processes.append(child)
        return child

    def rpc(method, params=None):
        check_deadline()
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(1)
            client.connect(str(sock))
            client.sendall((json.dumps({'id': 1, 'method': method, 'params': params or {}}) + '\n').encode())
            data = bytearray()
            while b'\n' not in data:
                chunk = client.recv(4096)
                if not chunk:
                    raise RuntimeError('Private RPC closed without a reply')
                data.extend(chunk)
                if len(data) > 65536:
                    raise RuntimeError('Private RPC reply exceeded bound')
            reply = json.loads(data.split(b'\n', 1)[0])
            if 'error' in reply:
                raise RuntimeError(str(reply['error']))
            return reply['result']

    def until(label, get, seconds=20):
        stop = min(deadline, time.monotonic() + seconds)
        last = None
        while time.monotonic() < stop:
            check_deadline()
            try:
                last = get()
                if last:
                    return last
            except (OSError, ValueError):
                pass
            time.sleep(.1)
        raise TimeoutError(label + ' did not settle')

    def ps(pid, field):
        if not isinstance(pid, int) or pid <= 1:
            return ''
        result = subprocess.run(['/bin/ps', '-ww', '-o', field, '-p', str(pid)],
                                env=env, capture_output=True, timeout=2)
        return result.stdout.decode().strip() if result.returncode == 0 else ''

    def matches(receipt):
        return (ps(receipt['pid'], 'lstart=') == receipt['started'] and
                ps(receipt['pid'], 'command=') == ' '.join([
                    receipt['registration']['program'], *receipt['registration']['args']]))

    def receipt():
        file = home / 'gateway/advertiser.json'
        if not file.exists():
            return None
        raw = file.read_bytes()
        if len(raw) > 4096:
            raise RuntimeError('Ownership receipt exceeded bound')
        value = json.loads(raw)
        pid = int((home / 'gateway/advertiser.pid').read_text())
        assert value['pid'] == pid and value['instance'] == instance
        expected = ['-R', value['registration']['args'][1], '_overseer-dev._tcp', 'local',
                    str(value['port']), 'fp=' + value['fingerprint'], 'inst=' + instance]
        assert value['registration'] == {'program': '/usr/bin/dns-sd', 'args': expected}
        assert instance in expected[1] and '_overseer._tcp' not in expected
        if not matches(value):
            return None  # a dead/stale receipt is transient while restart replaces it
        advertisers[pid] = value
        return value

    def resolve(value, label):
        probe = spawn(['/usr/bin/dns-sd', '-L', value['registration']['args'][1],
                       '_overseer-dev._tcp', 'local'], label)
        try:
            def found():
                text = (out / (label + '.log')).read_text(errors='replace')
                return (text if 'fp=' + value['fingerprint'] in text and 'inst=' + instance in text
                        and ':' + str(value['port']) in text else None)
            return until('exact unique development resolution', found)
        finally:
            stop(probe)

    def stop(child):
        if child.poll() is None:
            os.killpg(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=2)

    try:
        first = spawn([str(daemon), 'serve'], 'daemon-first')
        until('private daemon ready', lambda: rpc('gateway.status'))
        status = rpc('gateway.enable', {'port': 0})
        initial = until('current owned advertiser receipt', receipt)
        assert initial['fingerprint'] == status['fingerprint'] and initial['port'] == status['port']
        report['initial'] = initial
        report['resolutionFirst'] = resolve(initial, 'resolve-first')
        report['checks']['dev_registration_resolves_exact_fp_port_instance'] = True
        # Kill only the known daemon; its owned advertiser must survive long
        # enough for the next daemon's receipt-guarded orphan cleanup to act.
        first.kill()
        first.wait(timeout=2)
        assert matches(initial), 'Orphan precondition is required'
        spawn([str(daemon), 'serve'], 'daemon-restarted')
        replacement = until('new advertiser and old owned PID retired',
                            lambda: (value if (value := receipt()) and value['pid'] != initial['pid']
                                     and not ps(initial['pid'], 'command=') else None))
        report['restarted'] = replacement
        report['resolutionRestarted'] = resolve(replacement, 'resolve-restarted')
        report['checks']['restart_retires_exact_owned_orphan_and_readvertises'] = True
        rpc('gateway.disable')
        until('off withdraws owned advertiser', lambda: not ps(replacement['pid'], 'command='))
        assert not (home / 'gateway/advertiser.pid').exists()
        assert not (home / 'gateway/advertiser.json').exists()
        report['checks']['off_withdraws_and_removes_own_receipts'] = True
    except BaseException as error:
        report['error'] = str(error)
    finally:
        # Unknown/changed identities never broaden signal authority. Every
        # advertiser failure is recorded independently before result persistence.
        finalize_report(out, root, report, processes, advertisers, stop, matches, files)
    print(json.dumps({'out': str(out), 'checks': report['checks'], 'error': report.get('error'),
                      'remainingOwnedPids': report['cleanup']['remainingOwnedPids']}))
    return int(bool(report.get('error') or report.get('cleanupErrors') or report['cleanup']['errors'] or report['cleanup']['remainingOwnedPids'] or report['cleanup']['unverifiedOwnedPids']))


if __name__ == '__main__':
    sys.exit(main())
