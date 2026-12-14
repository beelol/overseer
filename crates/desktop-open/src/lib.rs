//! Structured desktop opening and one-shot delivery to a live desktop host.
mod broker;
mod request;

pub use broker::Broker;
pub use request::{Application, OpenMode, Request};
