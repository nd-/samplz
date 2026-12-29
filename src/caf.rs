//! AAC in a CAF, as in most Apple Loops: Apple wraps the codec's settings in
//! MPEG-4 descriptors ("esds"), where symphonia 0.5 expects the settings
//! alone and refuses the file. The file is read with its settings unwrapped,
//! and never written.
//!
//! So is a CAF whose channel layout is not as long as its channels say (some
//! of Apple's loops): symphonia then starts the next chunk at the wrong byte.
//!
//! A damaged CAF is refused here too: symphonia 0.5 makes room for whatever
//! size it declares, and a failed allocation ends the whole program.

use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

/// A CAF read with some of its bytes replaced.
pub struct Mended {
    file: BufReader<File>,
    position: u64,
    patches: Vec<Patch>,
}

/// What to read from `at` on, instead of what the file holds there.
struct Patch {
    at: u64,
    bytes: Vec<u8>,
}

impl Mended {
    /// `None` when the file is to be read as it is.
    pub fn open(path: &Path) -> io::Result<Option<Mended>> {
        let is_caf = path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("caf"));
        if !is_caf {
            return Ok(None);
        }
        let mut file = BufReader::new(File::open(path)?);
        let length = file.get_ref().metadata()?.len();
        let patches = match patches(&mut file, length) {
            Ok(patches) if !patches.is_empty() => patches,
            Err(error) if error.kind() == io::ErrorKind::InvalidData => return Err(error),
            // Nothing to mend, or cut short: symphonia says so better.
            Ok(_) | Err(_) => return Ok(None),
        };
        file.rewind()?;
        Ok(Some(Mended {
            file,
            position: 0,
            patches,
        }))
    }

    pub fn byte_len(&self) -> Option<u64> {
        self.file.get_ref().metadata().ok().map(|m| m.len())
    }
}

impl Read for Mended {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let read = self.file.read(buffer)?;
        let end = self.position + read as u64;
        for Patch { at, bytes } in &self.patches {
            let from = self.position.max(*at);
            let to = end.min(at + bytes.len() as u64);
            if from < to {
                buffer[(from - self.position) as usize..(to - self.position) as usize]
                    .copy_from_slice(&bytes[(from - at) as usize..(to - at) as usize]);
            }
        }
        self.position = end;
        Ok(read)
    }
}

impl Seek for Mended {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        self.position = self.file.seek(to)?;
        Ok(self.position)
    }
}

/// What symphonia is to read otherwise. `InvalidData` when a size declared is
/// more than the file, `length` bytes long, can hold.
fn patches(file: &mut (impl Read + Seek), length: u64) -> io::Result<Vec<Patch>> {
    let damaged = || io::Error::new(io::ErrorKind::InvalidData, "damaged CAF file");
    let mut header = [0; 8];
    file.read_exact(&mut header)?;
    if !header.starts_with(b"caff") {
        return Ok(Vec::new());
    }
    let mut aac = false;
    let mut patches = Vec::new();
    let mut position = 8;
    while position < length {
        let mut chunk = [0; 12];
        file.read_exact(&mut chunk)?;
        position += 12;
        let (id, size) = chunk.split_at(4);
        // -1: a sound going on to the end of the file.
        let Ok(size) = u64::try_from(i64::from_be_bytes(size.try_into().expect("8 bytes"))) else {
            break;
        };
        let fits = size <= length.saturating_sub(position);
        match id {
            b"desc" if size >= 12 => {
                let mut description = [0; 12];
                file.read_exact(&mut description)?;
                aac = &description[8..] == b"aac ";
            }
            b"kuki" => {
                if !fits {
                    return Err(damaged());
                }
                let mut wrapped = vec![0; size as usize];
                file.read_exact(&mut wrapped)?;
                if aac && let Some(settings) = unwrap(&wrapped) {
                    let mut settings = settings.to_vec();
                    settings.resize(wrapped.len(), 0);
                    patches.push(Patch {
                        at: position,
                        bytes: settings,
                    });
                }
            }
            b"chan" if size >= 12 => {
                let mut layout = [0; 12];
                file.read_exact(&mut layout)?;
                let channels = u32::from_be_bytes(layout[8..].try_into().expect("4 bytes"));
                // 20 bytes for each channel described. The chunk is made one
                // to skip: the channels are then the first ones.
                if 12 + u64::from(channels) * 20 != size {
                    patches.push(Patch {
                        at: position - 12,
                        bytes: b"free".to_vec(),
                    });
                }
            }
            b"pakt" if size >= 8 => {
                let mut packets = [0; 8];
                file.read_exact(&mut packets)?;
                // Each takes a byte of the sound at least.
                if u64::from_be_bytes(packets) > length {
                    return Err(damaged());
                }
            }
            _ => {}
        }
        if !fits {
            break;
        }
        position += size;
        file.seek(SeekFrom::Start(position))?;
    }
    Ok(patches)
}

/// The settings (AudioSpecificConfig) held by the descriptors of an "esds",
/// one inside the other; `None` when the bytes are not that.
fn unwrap(wrapped: &[u8]) -> Option<&[u8]> {
    let stream = descriptor(wrapped, 0x03)?;
    // The stream's number, then what its flags announce.
    let flags = *stream.get(2)?;
    let mut skipped = 3;
    if flags & 0x80 != 0 {
        skipped += 2;
    }
    if flags & 0x40 != 0 {
        skipped += 1 + usize::from(*stream.get(skipped)?);
    }
    if flags & 0x20 != 0 {
        skipped += 2;
    }
    let decoder = descriptor(stream.get(skipped..)?, 0x04)?;
    // The kind of sound, the size of the buffer, the bit rates.
    let settings = descriptor(decoder.get(13..)?, 0x05)?;
    (settings.len() >= 2).then_some(settings)
}

/// The content of the descriptor `bytes` start with, if it is a `tag`: its
/// length is written 7 bits a byte, the high bit saying another one follows.
fn descriptor(bytes: &[u8], tag: u8) -> Option<&[u8]> {
    let (&found, rest) = bytes.split_first()?;
    if found != tag {
        return None;
    }
    let mut length = 0;
    for (index, &byte) in rest.iter().enumerate().take(4) {
        length = length << 7 | usize::from(byte & 0x7f);
        if byte & 0x80 == 0 {
            return rest.get(index + 1..)?.get(..length);
        }
    }
    None
}
