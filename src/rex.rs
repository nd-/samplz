// ReCycle's loops: a sound cut into slices by its author, with its tempo.
// Two formats, told apart by what the file starts with, whatever its
// extension says:
//
// - ReCycle 1 (".rex"): an AIFF file whose sound is the slices one after the
//   other, each padded with silence up to a multiple of 256 frames, and an
//   `APPL` chunk signed "REX " saying where each slice is and the loop's
//   tempo. Read as the plain AIFF it also is, the loop stutters on the
//   padding and lasts too long. No specification is published: the layout
//   was read from two files written by ReCycle 1 (mono, 16 bits, 19 and 17
//   slices). In both, the padding is silence, the last slice ends with the
//   sound, and the slices end to end last what their positions in ticks
//   say. Stereo files were not seen: slices are taken as counted in frames.
// - REX2 (".rx2"): IFF chunks in a `CAT ` of type `REX2`, the sound whole in
//   `SDAT`, compressed without loss ("DWOP"), each slice a `SLCE` chunk.
//   Written after the description published with schwung-rex
//   (https://github.com/charlesvestal/schwung-rex, REX2_FORMAT.md), and
//   checked on a pack of 168 loops sold with their WAV: the same samples.
//
// `Rex::sound` gives the loop as a WAV held in memory, and `Rex::starts`
// where each slice begins, the loop points its author chose.

use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use crate::acid::Acid;

/// ReCycle 1: where the slices' table starts in the chunk, after a header
/// of 20 bytes used and zeros: 12 bytes a slice (first frame, frames,
/// position in ticks), 1000 slices at most.
const TABLE: usize = 1020;
const SLICE: usize = 12;
const MAX_SLICES: usize = 1000;

/// What a ReCycle file says of its loop.
#[derive(Debug, Clone, PartialEq)]
pub struct Rex {
    /// The loop's tempo as ReCycle wrote it, in BPM; 0 when not set.
    pub tempo: f64,
    pub rate: u32,
    pub channels: u16,
    pub bits: u16,
    /// Frames of the loop, and those each slice after the first starts at.
    frames: u64,
    starts: Vec<u64>,
    source: Source,
}

/// Where the sound is in the file.
#[derive(Debug, Clone, PartialEq)]
enum Source {
    /// ReCycle 1: plain samples, big-endian. Bytes a frame, where the first
    /// frame is, and each slice: its first frame and its frames.
    Slices {
        frame_bytes: u64,
        sound_at: u64,
        slices: Vec<(u32, u32)>,
    },
    /// REX2: where the compressed sound is, and its bytes.
    Dwop { at: u64, length: u64 },
}

/// Whether the file is ReCycle's, after its extension.
fn is_rex(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("rex") || e.eq_ignore_ascii_case("rx2"))
}

/// What a ".rex" or ".rx2" file says of its loop. Only the chunk headers
/// and the slices are read, never the sound. `None` for any other format,
/// for a file that cannot be read and for one whose slices do not fit its
/// sound: it is then read as a plain AIFF, if it is one.
pub fn read(path: &Path) -> Option<Rex> {
    if !is_rex(path) {
        return None;
    }
    find(&mut BufReader::new(File::open(path).ok()?))
}

fn be32(bytes: &[u8]) -> u32 {
    u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}

/// An AIFF sample rate: an 80-bit extended float.
fn extended(bytes: &[u8]) -> f64 {
    let exponent = i32::from(u16::from_be_bytes([bytes[0], bytes[1]]) & 0x7fff);
    let mantissa = u64::from_be_bytes([
        bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8], bytes[9],
    ]);
    mantissa as f64 * 2f64.powi(exponent - 16383 - 63)
}

fn find<R: Read + Seek>(file: &mut R) -> Option<Rex> {
    // A chunk says its own size, up to 4 GiB whatever the file holds, and
    // the sound is later read into memory by what was kept from here.
    let length = file.seek(SeekFrom::End(0)).ok()?;
    file.rewind().ok()?;
    let mut header = [0u8; 12];
    file.read_exact(&mut header).ok()?;
    match (&header[0..4], &header[8..12]) {
        (b"FORM", b"AIFF") => find_slices(file, length),
        (b"CAT ", b"REX2") => find_rex2(file, length),
        _ => None,
    }
}

/// Walks the chunks of ReCycle 1's AIFF: it writes the sound first, then
/// its own chunk, then `COMM`.
fn find_slices<R: Read + Seek>(file: &mut R, length: u64) -> Option<Rex> {
    let mut comm = None;
    // Where the first frame is, and the bytes of sound from there.
    let mut sound = None;
    let mut table = None;
    let mut at = 12u64;
    let mut chunk = [0u8; 8];
    while file.read_exact(&mut chunk).is_ok() {
        let size = u64::from(be32(&chunk[4..8]));
        match &chunk[0..4] {
            b"COMM" if size >= 18 => {
                let mut body = [0u8; 18];
                file.read_exact(&mut body).ok()?;
                comm = Some(body);
            }
            b"SSND" if size >= 8 => {
                let mut offset = [0u8; 4];
                file.read_exact(&mut offset).ok()?;
                let skipped = 8 + u64::from(be32(&offset));
                let sound_at = at + 8 + skipped;
                let held = length.saturating_sub(sound_at);
                sound = Some((sound_at, size.checked_sub(skipped)?.min(held)));
            }
            b"APPL" if size >= 20 && table.is_none() => {
                let wanted = (TABLE + SLICE * MAX_SLICES).min(size as usize);
                let mut body = vec![0u8; wanted];
                file.read_exact(&mut body).ok()?;
                if &body[0..4] == b"REX " {
                    table = Some(body);
                }
            }
            _ => {}
        }
        // Chunks are padded to an even size.
        at += 8 + size + (size & 1);
        file.seek(SeekFrom::Start(at)).ok()?;
    }
    parse_slices(&comm?, sound?, &table?)
}

fn parse_slices(comm: &[u8; 18], (sound_at, sound_bytes): (u64, u64), table: &[u8]) -> Option<Rex> {
    let channels = u16::from_be_bytes([comm[0], comm[1]]);
    let bits = u16::from_be_bytes([comm[6], comm[7]]);
    let rate = extended(&comm[8..18]);
    // No more channels than a WAV's frame can say the size of.
    if !(1..=256).contains(&channels)
        || !(1..=32).contains(&bits)
        || !(1.0..=4_000_000.0).contains(&rate)
    {
        return None;
    }
    let frame_bytes = u64::from(channels) * u64::from(bits.div_ceil(8));

    let count = usize::from(u16::from_be_bytes([table[14], table[15]]));
    if count > MAX_SLICES || table.len() < TABLE + SLICE * count {
        return None;
    }
    let mut slices = Vec::with_capacity(count);
    let mut starts = Vec::with_capacity(count);
    let mut frames = 0u64;
    for slice in table[TABLE..TABLE + SLICE * count].as_chunks::<SLICE>().0 {
        let (start, length) = (be32(&slice[0..4]), be32(&slice[4..8]));
        if (u64::from(start) + u64::from(length)) * frame_bytes > sound_bytes {
            return None;
        }
        if length > 0 {
            if frames > 0 {
                starts.push(frames);
            }
            slices.push((start, length));
            frames += u64::from(length);
        }
    }
    // Slices one over the other would add up to more than the sound.
    if slices.is_empty() || frames * frame_bytes > sound_bytes {
        return None;
    }
    Some(Rex {
        tempo: f64::from(be32(&table[16..20])) / 1000.0,
        rate: rate.round() as u32,
        channels,
        bits,
        frames,
        starts,
        source: Source::Slices {
            frame_bytes,
            sound_at,
            slices,
        },
    })
}

/// Walks the chunks of a REX2 file. A `CAT ` only gathers the chunks that
/// follow its 12 bytes: they are walked as the others.
fn find_rex2<R: Read + Seek>(file: &mut R, file_length: u64) -> Option<Rex> {
    let mut tempo = 0.0;
    let mut sound = None;
    let mut compressed = None;
    let mut slices: Vec<(u32, u32)> = Vec::new();
    let mut at = 12u64;
    let mut chunk = [0u8; 8];
    while file.read_exact(&mut chunk).is_ok() {
        let size = u64::from(be32(&chunk[4..8]));
        match &chunk[0..4] {
            b"CAT " => {
                at += 12;
                file.seek(SeekFrom::Start(at)).ok()?;
                continue;
            }
            b"GLOB" if size >= 20 => {
                let mut body = [0u8; 20];
                file.read_exact(&mut body).ok()?;
                tempo = f64::from(be32(&body[16..20])) / 1000.0;
            }
            // Channels, a code for the bits, the rate, the frames.
            b"SINF" if size >= 10 => {
                let mut body = [0u8; 10];
                file.read_exact(&mut body).ok()?;
                sound = Some(body);
            }
            // First frame and frames; a slice of one frame or none is a
            // mark of ReCycle's own, not a slice.
            b"SLCE" if size >= 8 => {
                let mut body = [0u8; 8];
                file.read_exact(&mut body).ok()?;
                slices.push((be32(&body[0..4]), be32(&body[4..8])));
            }
            b"SDAT" => compressed = Some((at + 8, size)),
            _ => {}
        }
        at += 8 + size + (size & 1);
        file.seek(SeekFrom::Start(at)).ok()?;
    }
    let (sound, (at, length)) = (sound?, compressed?);

    let channels = u16::from(sound[0]);
    let bits = match sound[1] {
        3 => 16,
        5 => 24,
        _ => return None,
    };
    let rate = match be32(&sound[2..6]) {
        0 => 44_100,
        rate => rate,
    };
    let frames = u64::from(be32(&sound[6..10]));
    // A sample takes a bit at least: no more frames than the sound can hold.
    if !(1..=2).contains(&channels)
        || rate > 4_000_000
        || frames == 0
        || at + length > file_length
        || frames * u64::from(channels) > length * 8
    {
        return None;
    }
    let mut starts: Vec<u64> = slices
        .iter()
        .filter(|(start, length)| *length > 1 && *start > 0 && u64::from(*start) < frames)
        .map(|(start, _)| u64::from(*start))
        .collect();
    starts.sort_unstable();
    starts.dedup();
    Some(Rex {
        tempo,
        rate,
        channels,
        bits,
        frames,
        starts,
        source: Source::Dwop { at, length },
    })
}

impl Rex {
    pub fn seconds(&self) -> f64 {
        self.frames as f64 / f64::from(self.rate)
    }

    /// The codec, named as symphonia would.
    pub fn codec(&self) -> String {
        match self.source {
            Source::Slices { .. } => format!("pcm_s{}be", self.bits),
            Source::Dwop { .. } => "dwop".to_string(),
        }
    }

    /// Where each slice after the first starts, in seconds: what cuts the
    /// waveform into regions, in place of the attacks found in the sound.
    pub fn starts(&self) -> Vec<f32> {
        self.starts
            .iter()
            .map(|frame| (*frame as f64 / f64::from(self.rate)) as f32)
            .collect()
    }

    /// The loop as an ACID chunk would say it, so that it is kept and shown
    /// the same way: a loop, of the whole number of beats its tempo and its
    /// length give. 0 beats when they give no whole number (a tempo not
    /// set, or set for a length that is not the sound's): the tempo is then
    /// worked out as for a loop no file describes.
    pub fn as_loop(&self) -> Acid {
        let beats = self.tempo * self.seconds() / 60.0;
        let whole = beats.round();
        Acid {
            beats: if (1.0..=4096.0).contains(&whole) && (beats - whole).abs() <= 0.05 {
                whole as u32
            } else {
                0
            },
            root: None,
            looped: true,
        }
    }

    /// The loop as a WAV file of its own held in memory, a ".rex"'s slices
    /// end to end: a loop of a few bars, never a long recording. A WAV
    /// rather than an AIFF: symphonia 0.5 counts an AIFF's sound 8 bytes
    /// too long.
    pub fn sound(&self, path: &Path) -> io::Result<Vec<u8>> {
        let too_long = || io::Error::new(io::ErrorKind::InvalidData, "sound too long");
        let sample_bytes = self.bits.div_ceil(8);
        let frame_bytes = u32::from(self.channels) * u32::from(sample_bytes);
        let data = u32::try_from(self.frames * u64::from(frame_bytes)).map_err(|_| too_long())?;
        let padding = data & 1;
        let riff = data
            .checked_add(4 + 8 + 16 + 8 + padding)
            .ok_or_else(too_long)?;

        let mut bytes = Vec::with_capacity(riff as usize + 8);
        bytes.extend(b"RIFF");
        bytes.extend(riff.to_le_bytes());
        bytes.extend(b"WAVEfmt ");
        bytes.extend(16u32.to_le_bytes());
        bytes.extend(1u16.to_le_bytes());
        bytes.extend(self.channels.to_le_bytes());
        bytes.extend(self.rate.to_le_bytes());
        bytes.extend(self.rate.saturating_mul(frame_bytes).to_le_bytes());
        bytes.extend((frame_bytes as u16).to_le_bytes());
        bytes.extend(self.bits.to_le_bytes());
        bytes.extend(b"data");
        bytes.extend(data.to_le_bytes());
        let sound = bytes.len();
        let mut file = File::open(path)?;
        match &self.source {
            Source::Slices {
                frame_bytes,
                sound_at,
                slices,
            } => {
                for (start, frames) in slices {
                    file.seek(SeekFrom::Start(sound_at + u64::from(*start) * frame_bytes))?;
                    let from = bytes.len();
                    bytes.resize(from + (u64::from(*frames) * frame_bytes) as usize, 0);
                    file.read_exact(&mut bytes[from..])?;
                }
                // An AIFF's samples are big-endian, and signed even on 8 bits.
                if sample_bytes == 1 {
                    bytes[sound..].iter_mut().for_each(|byte| *byte ^= 0x80);
                } else {
                    bytes[sound..]
                        .chunks_exact_mut(usize::from(sample_bytes))
                        .for_each(|sample| sample.reverse());
                }
            }
            Source::Dwop { at, length } => {
                file.seek(SeekFrom::Start(*at))?;
                let mut compressed = vec![0u8; *length as usize];
                file.read_exact(&mut compressed)?;
                decompress(
                    &compressed,
                    self.frames,
                    usize::from(self.channels),
                    usize::from(sample_bytes),
                    &mut bytes,
                )
                .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "damaged sound"))?;
            }
        }
        if padding == 1 {
            bytes.push(0);
        }
        Ok(bytes)
    }
}

/// The bits of REX2's compressed sound, the highest of each byte first.
struct Bits<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    /// `None` past the end.
    fn next(&mut self) -> Option<u64> {
        let byte = self.bytes.get(self.at / 8)?;
        let bit = (byte >> (7 - self.at % 8)) & 1;
        self.at += 1;
        Some(u64::from(bit))
    }
}

/// What the decoder keeps for a channel: the last sample and its first four
/// differences, all doubled, how large each has been lately, and the width
/// of the last code read.
struct Channel {
    differences: [i32; 5],
    energies: [u32; 5],
    range: u64,
    width: i32,
}

impl Channel {
    fn new() -> Channel {
        Channel {
            differences: [0; 5],
            energies: [2560; 5],
            range: 2,
            width: 0,
        }
    }

    /// The next sample. Each is written as what must be added to one of the
    /// differences, the one smallest lately (the sound guessed best from
    /// it): a count of steps as zeros ended by a one, the step following
    /// that difference's size, then what is left under a step. `None` when
    /// the bits run out or say sizes no sound has.
    fn next(&mut self, bits: &mut Bits) -> Option<i32> {
        let mut order = 0;
        for i in 1..5 {
            if self.energies[i] < self.energies[order] {
                order = i;
            }
        }
        let mut step = u64::from(self.energies[order].wrapping_mul(3).wrapping_add(36) >> 7);
        let mut value = 0u64;
        let mut zeros = 0;
        while bits.next()? == 0 {
            value = value.wrapping_add(step);
            zeros += 1;
            // Seven steps in vain: four times larger ones.
            if zeros % 7 == 0 {
                step *= 4;
                if step > 1 << 40 {
                    return None;
                }
            }
        }
        // What is left, from 0 to the step, takes `width` bits or one more:
        // the range, a power of two just above the step, follows it.
        if step >= self.range {
            while step >= self.range {
                self.range *= 2;
                self.width += 1;
            }
        } else {
            while step < self.range / 2 {
                self.range /= 2;
                self.width -= 1;
            }
        }
        if self.width > 32 {
            return None;
        }
        let mut rest = 0;
        for _ in 0..self.width {
            rest = rest * 2 + bits.next()?;
        }
        let short = self.range - step;
        if rest >= short {
            rest = short + (rest - short) * 2 + bits.next()?;
        }
        let value = value.wrapping_add(rest) as u32;
        // Even values are positive, odd ones negative; doubled either way.
        let delta = (value ^ (value & 1).wrapping_neg()) as i32;

        // The difference of that order takes the value; those below add up
        // to the sample, those above are worked out again.
        let old = self.differences;
        let new = &mut self.differences;
        new[order] = delta;
        for i in (0..order).rev() {
            new[i] = old[i].wrapping_add(new[i + 1]);
        }
        for i in order + 1..5 {
            new[i] = new[i - 1].wrapping_sub(old[i - 1]);
        }
        for (energy, difference) in self.energies.iter_mut().zip(self.differences) {
            let size = (difference ^ (difference >> 31)) as u32;
            *energy = energy.wrapping_add(size).wrapping_sub(*energy >> 5);
        }
        Some(self.differences[0] >> 1)
    }
}

/// Decodes `frames` frames of REX2's sound into `sound`, little-endian
/// samples of `sample_bytes` bytes. A stereo sound holds its left channel
/// and what the right one adds to it.
fn decompress(
    compressed: &[u8],
    frames: u64,
    channels: usize,
    sample_bytes: usize,
    sound: &mut Vec<u8>,
) -> Option<()> {
    let mut bits = Bits {
        bytes: compressed,
        at: 0,
    };
    let mut left = Channel::new();
    let mut right = Channel::new();
    for _ in 0..frames {
        let sample = left.next(&mut bits)?;
        sound.extend(&sample.to_le_bytes()[..sample_bytes]);
        if channels == 2 {
            let sample = sample.wrapping_add(right.next(&mut bits)?);
            sound.extend(&sample.to_le_bytes()[..sample_bytes]);
        }
    }
    Some(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Cursor;

    /// 44 100 Hz as an 80-bit extended float.
    const RATE_44100: [u8; 10] = [0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0];

    /// A ".rex" as ReCycle 1 writes it, mono, 16 bits, 44.1 kHz: the sound
    /// 484 bytes into `SSND`, each slice padded with silence to a multiple
    /// of 256 frames, then the "REX " chunk, then `COMM`. Each slice holds
    /// its own number (1, 2…) on every frame.
    pub(crate) fn rex_file(tempo_thousandths: u32, slices: &[u32]) -> Vec<u8> {
        let mut sound: Vec<i16> = Vec::new();
        let mut table = Vec::new();
        for (number, frames) in slices.iter().enumerate() {
            table.extend((sound.len() as u32).to_be_bytes());
            table.extend(frames.to_be_bytes());
            table.extend(0u32.to_be_bytes());
            sound.extend(vec![number as i16 + 1; *frames as usize]);
            if number + 1 < slices.len() {
                sound.resize(sound.len().next_multiple_of(256), 0);
            }
        }
        let mut appl = b"REX \xd1\xd1\xd1\xda\x01\0\0\0\x0f\0".to_vec();
        appl.extend((slices.len() as u16).to_be_bytes());
        appl.extend(tempo_thousandths.to_be_bytes());
        appl.resize(TABLE, 0);
        appl.extend(table);
        appl.resize(TABLE + SLICE * MAX_SLICES, 0);

        let mut ssnd = 484u32.to_be_bytes().to_vec();
        ssnd.extend(512u32.to_be_bytes());
        ssnd.extend([0u8; 484]);
        for sample in &sound {
            ssnd.extend(sample.to_be_bytes());
        }
        let mut comm = 1u16.to_be_bytes().to_vec();
        comm.extend((sound.len() as u32).to_be_bytes());
        comm.extend(16u16.to_be_bytes());
        comm.extend(RATE_44100);

        let mut file = b"FORM\0\0\0\0AIFF".to_vec();
        for (id, body) in [(b"SSND", ssnd), (b"APPL", appl), (b"COMM", comm)] {
            file.extend(id);
            file.extend((body.len() as u32).to_be_bytes());
            file.extend(body);
        }
        let size = (file.len() - 8) as u32;
        file[4..8].copy_from_slice(&size.to_be_bytes());
        file
    }

    fn written(dir: &crate::test_support::TempDir, name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn the_rate_of_an_aiff() {
        assert_eq!(extended(&RATE_44100), 44_100.0);
        assert_eq!(
            extended(&[0x40, 0x0e, 0xbb, 0x80, 0, 0, 0, 0, 0, 0]),
            48_000.0
        );
        assert_eq!(extended(&[0; 10]), 0.0);
    }

    #[test]
    fn slices_and_tempo() {
        // A second in three slices, two beats at 120.
        let rex = find(&mut Cursor::new(rex_file(
            120_000,
            &[11_025, 11_025, 22_050],
        )))
        .unwrap();
        assert_eq!(rex.tempo, 120.0);
        // In the file each slice starts on a multiple of 256 frames.
        let Source::Slices { slices, .. } = &rex.source else {
            panic!("{:?}", rex.source);
        };
        assert_eq!(slices, &[(0, 11_025), (11_264, 11_025), (22_528, 22_050)]);
        assert_eq!((rex.seconds(), rex.codec().as_str()), (1.0, "pcm_s16be"));
        // End to end, the padding gone: a quarter and a half of a second.
        assert_eq!(rex.starts(), [0.25, 0.5]);
        assert_eq!(
            rex.as_loop(),
            Acid {
                beats: 2,
                root: None,
                looped: true
            }
        );
    }

    #[test]
    fn a_tempo_that_gives_no_whole_beats_gives_none() {
        let beats = |tempo| {
            find(&mut Cursor::new(rex_file(tempo, &[44_100])))
                .unwrap()
                .as_loop()
                .beats
        };
        assert_eq!(beats(120_000), 2);
        // A tempo a little off the one the length gives is still whole beats.
        assert_eq!(beats(119_900), 2);
        assert_eq!(beats(144_000), 0);
        assert_eq!(beats(0), 0);
        assert_eq!(beats(u32::MAX), 0);
    }

    #[test]
    fn the_sound_is_the_slices_end_to_end() {
        let dir = crate::test_support::TempDir::new();
        let path = written(&dir, "Loop.REX", &rex_file(120_000, &[3, 300, 2]));
        let sound = read(&path).unwrap().sound(&path).unwrap();
        assert_eq!(&sound[0..4], b"RIFF");
        assert_eq!(
            u32::from_le_bytes(sound[4..8].try_into().unwrap()) as usize,
            sound.len() - 8
        );
        // Mono, 44.1 kHz, 16 bits; 305 frames, the padding left out.
        assert_eq!(&sound[22..28], [1, 0, 0x44, 0xac, 0, 0]);
        assert_eq!(&sound[34..44], b"\x10\0data\x62\x02\0\0");
        let samples: Vec<i16> = sound[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        let mut expected = vec![1i16; 3];
        expected.extend(vec![2; 300]);
        expected.extend(vec![3; 2]);
        assert_eq!(samples, expected);
    }

    #[test]
    fn read_after_the_extension_whatever_its_case() {
        let dir = crate::test_support::TempDir::new();
        let file = rex_file(120_000, &[100, 100]);
        for name in ["a.rex", "B.REX", "été 🥁 #1.Rex"] {
            assert!(read(&written(&dir, name, &file)).is_some(), "{name}");
        }
        for name in ["a.aiff", "a.rex.txt", "rex", "a.rcy"] {
            assert_eq!(read(&written(&dir, name, &file)), None, "{name}");
        }
    }

    #[test]
    fn a_table_that_does_not_fit_the_sound_is_not_read() {
        let good = rex_file(120_000, &[300, 300]);
        let appl = good.windows(4).position(|w| w == b"APPL").unwrap() + 8;
        let slice = |n: usize| appl + TABLE + SLICE * n;
        assert!(find(&mut Cursor::new(good.clone())).is_some());

        // A slice past the end of the sound, by its start or its length.
        for (at, value) in [
            (slice(1), u32::MAX),
            (slice(1) + 4, 400),
            (slice(0) + 4, u32::MAX),
        ] {
            let mut file = good.clone();
            file[at..at + 4].copy_from_slice(&value.to_be_bytes());
            assert_eq!(find(&mut Cursor::new(file)), None, "{value} at {at}");
        }
        // More slices than the chunk can hold, or none.
        for count in [0u16, 1001, u16::MAX] {
            let mut file = good.clone();
            file[appl + 14..appl + 16].copy_from_slice(&count.to_be_bytes());
            assert_eq!(find(&mut Cursor::new(file)), None, "{count} slices");
        }
        // Another program's chunk, a plain AIFF, a file cut short.
        let mut other = good.clone();
        other[appl..appl + 4].copy_from_slice(b"stoc");
        assert_eq!(find(&mut Cursor::new(other)), None);
        for length in [0, 4, 12, 20, appl + 10, appl + TABLE + 5] {
            assert_eq!(
                find(&mut Cursor::new(good[..length].to_vec())),
                None,
                "{length}"
            );
        }
    }

    /// The file with its sound last, as nothing writes it: `SSND` can then
    /// say any size without hiding the chunks after it.
    fn sound_last(file: &[u8]) -> Vec<u8> {
        let ssnd = 12..file.windows(4).position(|w| w == b"APPL").unwrap();
        let mut moved = file[..12].to_vec();
        moved.extend(&file[ssnd.end..]);
        moved.extend(&file[ssnd]);
        moved
    }

    #[test]
    fn a_sound_larger_than_the_file_is_not_read() {
        let good = sound_last(&rex_file(120_000, &[300, 300]));
        let appl = good.windows(4).position(|w| w == b"APPL").unwrap() + 8;
        let ssnd = good.windows(4).position(|w| w == b"SSND").unwrap();
        let slice = |n: usize| appl + TABLE + SLICE * n;
        assert!(find(&mut Cursor::new(good.clone())).is_some());

        // 4 GiB of sound by what `SSND` says, and a slice taking a quarter.
        let mut file = good.clone();
        file[ssnd + 4..ssnd + 8].copy_from_slice(&u32::MAX.to_be_bytes());
        file[slice(1) + 4..slice(1) + 8].copy_from_slice(&0x2000_0000u32.to_be_bytes());
        assert_eq!(find(&mut Cursor::new(file)), None);

        // Slices one over the other: more sound than the file holds.
        let mut file = good.clone();
        file[slice(1)..slice(1) + 4].copy_from_slice(&0u32.to_be_bytes());
        file[slice(1) + 4..slice(1) + 8].copy_from_slice(&812u32.to_be_bytes());
        assert_eq!(find(&mut Cursor::new(file)), None);
    }

    #[test]
    fn a_rex2_sound_larger_than_the_file_is_not_read() {
        let dir = crate::test_support::TempDir::new();
        // `SDAT` says 4 GiB, enough for the 2 GiB of samples `SINF` says.
        let mut file = rx2_file(0, &[], (2, 5, 0x1555_5555), &[0xff; 200]);
        let sdat = file.windows(4).position(|w| w == b"SDAT").unwrap();
        file[sdat + 4..sdat + 8].copy_from_slice(&u32::MAX.to_be_bytes());
        let path = written(&dir, "huge.rx2", &file);
        assert_eq!(read(&path), None);
    }

    #[test]
    fn absurd_headers_are_refused() {
        let good = rex_file(120_000, &[300, 300]);
        let comm = good.windows(4).position(|w| w == b"COMM").unwrap() + 8;
        // No channel, no bits, too many of either, a rate of 0 or not a
        // number.
        for (at, bytes) in [
            (comm, &[0u8, 0][..]),
            (comm + 6, &[0, 0]),
            (comm + 6, &[0, 33]),
            (comm, &[1, 1]),
            (comm + 8, &[0; 10]),
            (
                comm + 8,
                &[0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
            ),
        ] {
            let mut file = good.clone();
            file[at..at + bytes.len()].copy_from_slice(bytes);
            assert_eq!(find(&mut Cursor::new(file)), None, "{bytes:?} at {at}");
        }
        // An offset into the sound larger than the sound.
        let mut file = good.clone();
        file[20..24].copy_from_slice(&u32::MAX.to_be_bytes());
        assert_eq!(find(&mut Cursor::new(file)), None);
    }

    /// A REX2 file: its tempo, its `SLCE` chunks (first frame, frames) in a
    /// `CAT ` of their own as ReCycle writes them, then `SINF` and `SDAT`.
    pub(crate) fn rx2_file(
        tempo_thousandths: u32,
        slices: &[(u32, u32)],
        (channels, bits_code, frames): (u8, u8, u32),
        compressed: &[u8],
    ) -> Vec<u8> {
        fn chunk(id: &[u8; 4], body: &[u8]) -> Vec<u8> {
            let mut chunk = id.to_vec();
            chunk.extend((body.len() as u32).to_be_bytes());
            chunk.extend(body);
            if body.len() % 2 == 1 {
                chunk.push(0);
            }
            chunk
        }
        let mut glob = vec![0u8; 16];
        glob.extend(tempo_thousandths.to_be_bytes());
        glob.extend([1, 0]);
        let mut list = b"SLCL".to_vec();
        for (start, length) in slices {
            let mut slice = start.to_be_bytes().to_vec();
            slice.extend(length.to_be_bytes());
            slice.extend([0x7f, 0xff, 0]);
            list.extend(chunk(b"SLCE", &slice));
        }
        let mut sinf = vec![channels, bits_code];
        sinf.extend(44_100u32.to_be_bytes());
        sinf.extend(frames.to_be_bytes());
        sinf.extend(0u32.to_be_bytes());
        sinf.extend(frames.to_be_bytes());

        let mut body = b"REX2".to_vec();
        body.extend(chunk(b"HEAD", &[0; 29]));
        body.extend(chunk(b"GLOB", &glob));
        body.extend(chunk(b"CAT ", &list));
        body.extend(chunk(b"SINF", &sinf));
        body.extend(chunk(b"SDAT", compressed));
        chunk(b"CAT ", &body)
    }

    /// Bytes that are no sound but decode as one: enough ones among them
    /// for the counts of steps to stay short.
    fn compressed(length: usize) -> Vec<u8> {
        let mut x = 42u64;
        (0..length)
            .map(|_| {
                x = (x * 1_103_515_245 + 12_345) % (1 << 31);
                (x >> 16) as u8 | 0x11
            })
            .collect()
    }

    fn samples(sound: &[u8]) -> Vec<i16> {
        sound[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
            .collect()
    }

    /// The samples expected are those of a decoder written apart from this
    /// one, in Python, after it gave the samples of a real loop's WAV.
    #[test]
    fn rex2_sound_decoded() {
        let dir = crate::test_support::TempDir::new();
        let sum = |samples: &[i16]| samples.iter().map(|s| i64::from(*s)).sum::<i64>();

        let file = rx2_file(120_000, &[], (1, 3, 2000), &compressed(4000));
        let path = written(&dir, "mono.rx2", &file);
        let rex = read(&path).unwrap();
        assert_eq!((rex.channels, rex.bits, rex.rate), (1, 16, 44_100));
        assert_eq!(rex.codec(), "dwop");
        let mono = samples(&rex.sound(&path).unwrap());
        assert_eq!(mono.len(), 2000);
        assert_eq!(mono[..8], [4, 16, -7, -39, -102, -104, -143, -185]);
        assert_eq!(sum(&mono), -1_092_335);

        // Left, then right worked out from what it adds to the left.
        let file = rx2_file(120_000, &[], (2, 3, 1000), &compressed(4000));
        let path = written(&dir, "stereo.RX2", &file);
        let stereo = samples(&read(&path).unwrap().sound(&path).unwrap());
        assert_eq!(stereo.len(), 2000);
        assert_eq!(stereo[..8], [4, 21, -49, -91, 33, -5, -42, -125]);
        assert_eq!(sum(&stereo), -1_233_879);

        // 24 bits: the same samples, a byte wider.
        let file = rx2_file(120_000, &[], (1, 5, 2000), &compressed(4000));
        let path = written(&dir, "24.rx2", &file);
        let rex = read(&path).unwrap();
        assert_eq!(rex.bits, 24);
        let sound = rex.sound(&path).unwrap();
        assert_eq!(sound.len(), 44 + 6000);
        assert_eq!(sound[44..50], [4, 0, 0, 16, 0, 0]);
        assert_eq!(sound[50..53], [0xf9, 0xff, 0xff]);
    }

    #[test]
    fn rex2_slices_and_tempo() {
        // A second, two beats at 120. ReCycle's own marks, of a frame or
        // none, are no slices; nor is what starts past the end.
        let slices = [
            (0, 11_025),
            (5000, 1),
            (11_025, 11_025),
            (20_000, 0),
            (22_050, 22_050),
            (44_100, 500),
        ];
        let file = rx2_file(120_000, &slices, (2, 3, 44_100), &[0xff; 11_025]);
        let rex = find(&mut Cursor::new(file)).unwrap();
        assert_eq!(rex.tempo, 120.0);
        assert_eq!(rex.seconds(), 1.0);
        assert_eq!(rex.starts(), [0.25, 0.5]);
        assert_eq!(rex.as_loop().beats, 2);
    }

    #[test]
    fn a_rex2_that_makes_no_sense_is_not_read() {
        let good = |sound| rx2_file(120_000, &[(0, 100)], sound, &[0xff; 100]);
        assert!(find(&mut Cursor::new(good((1, 3, 800)))).is_some());
        // No channel or three, bits unknown, no frame, more frames than the
        // sound's bits could say.
        for sound in [
            (0, 3, 800),
            (3, 3, 800),
            (1, 4, 800),
            (1, 3, 0),
            (1, 3, 801),
            (2, 3, 401),
        ] {
            assert_eq!(find(&mut Cursor::new(good(sound))), None, "{sound:?}");
        }
        // Without its sound, cut short, or of another type.
        let file = good((1, 3, 800));
        let sdat = file.windows(4).position(|w| w == b"SDAT").unwrap();
        assert_eq!(find(&mut Cursor::new(file[..sdat].to_vec())), None);
        for length in [0, 4, 11, 20] {
            assert_eq!(
                find(&mut Cursor::new(file[..length].to_vec())),
                None,
                "{length}"
            );
        }
        let mut other = file.clone();
        other[8..12].copy_from_slice(b"REX3");
        assert_eq!(find(&mut Cursor::new(other)), None);
    }

    #[test]
    fn damaged_rex2_sound_is_an_error() {
        let dir = crate::test_support::TempDir::new();
        // Zeros: steps counted without end. Too short: the bits run out.
        for (name, compressed) in [
            ("zeros.rx2", vec![0u8; 4000]),
            ("short.rx2", vec![0xff; 100]),
        ] {
            let path = written(&dir, name, &rx2_file(0, &[], (1, 3, 800), &compressed));
            let rex = read(&path).unwrap();
            assert!(rex.sound(&path).is_err(), "{name}");
        }
        // The file cut inside its sound.
        let file = rx2_file(0, &[], (1, 3, 800), &[0xff; 200]);
        let path = written(&dir, "cut.rx2", &file[..file.len() - 50]);
        assert_eq!(read(&path), None);
    }
}
