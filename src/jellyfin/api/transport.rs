use std::fmt;
use std::io::{self, ErrorKind};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportKind {
    NoConnection,
    Tls,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransportError {
    pub kind: TransportKind,
    message: String,
}

impl TransportError {
    pub fn other(message: &str) -> Self {
        Self {
            kind: TransportKind::Other,
            message: message.to_string(),
        }
    }
}

impl From<&ureq::Error> for TransportError {
    fn from(error: &ureq::Error) -> Self {
        Self {
            kind: kind_of(error),
            message: error.to_string(),
        }
    }
}

impl fmt::Display for TransportError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let failure = match self.kind {
            TransportKind::Tls => "could not make a secure connection to Jellyfin",
            TransportKind::NoConnection | TransportKind::Other => "could not reach Jellyfin",
        };
        write!(formatter, "{failure}: {}", self.message)
    }
}

fn kind_of(error: &ureq::Error) -> TransportKind {
    match error {
        ureq::Error::HostNotFound | ureq::Error::ConnectionFailed => TransportKind::NoConnection,
        ureq::Error::Tls(_) => TransportKind::Tls,
        ureq::Error::Rustls(error) => tls_kind(error),
        ureq::Error::Io(error) => io_kind(error),
        _ => TransportKind::Other,
    }
}

fn io_kind(error: &io::Error) -> TransportKind {
    let tls = error
        .get_ref()
        .and_then(|source| source.downcast_ref::<rustls::Error>());
    match (tls, error.kind()) {
        (Some(tls), _) => tls_kind(tls),
        (None, ErrorKind::TimedOut | ErrorKind::WouldBlock) => TransportKind::Other,
        (None, _) => TransportKind::NoConnection,
    }
}

fn tls_kind(error: &rustls::Error) -> TransportKind {
    match error {
        rustls::Error::InvalidMessage(rustls::InvalidMessage::InvalidContentType) => {
            TransportKind::NoConnection
        }
        _ => TransportKind::Tls,
    }
}
