//! Stands in for the `trash` crate, which does not compile for iOS.
//! It never deletes anything: it always answers with an error.
use std::path::Path;

#[derive(Debug)]
pub struct Error;

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("no trash on iOS")
    }
}

impl std::error::Error for Error {}

pub fn delete<T: AsRef<Path>>(_path: T) -> Result<(), Error> {
    Err(Error)
}
