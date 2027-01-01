//! The audio output: which of the system's sound servers a sound is played
//! through, and how it is opened. Only Linux has several.

use std::error::Error;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use rodio::cpal::{self, traits::HostTrait};
use rodio::{CpalError, CpalErrorKind, DeviceSinkBuilder, DeviceTrait, MixerDeviceSink};
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Output {
    /// The system's own. On Linux ALSA, which PipeWire and PulseAudio answer
    /// too, then PulseAudio when ALSA does not open (without their ALSA
    /// plugin, the sound server keeps the card for itself). Not the other
    /// way round: cpal gives PulseAudio a name holding the process's number,
    /// so that a volume set in the system's mixer would be lost at each launch.
    #[default]
    Automatic,
    #[cfg(target_os = "linux")]
    Alsa,
    #[cfg(target_os = "linux")]
    PulseAudio,
    #[cfg(target_os = "linux")]
    Jack,
}

/// An output the user can choose.
#[derive(Debug, Clone, Serialize)]
pub struct Choice {
    pub id: &'static str,
    pub name: &'static str,
}

/// The outputs to choose from; none where there is a single one.
pub fn choices() -> Vec<Choice> {
    #[cfg(target_os = "linux")]
    return vec![
        Choice {
            id: "automatic",
            name: "Automatic",
        },
        Choice {
            id: "alsa",
            name: "ALSA",
        },
        Choice {
            id: "pulseaudio",
            name: "PulseAudio or PipeWire",
        },
        Choice {
            id: "jack",
            name: "JACK",
        },
    ];
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    Vec::new()
}

impl Output {
    /// The output a choice's `id` names; an unknown one is `Automatic`.
    pub fn from_id(id: &str) -> Self {
        match id {
            #[cfg(target_os = "linux")]
            "alsa" => Output::Alsa,
            #[cfg(target_os = "linux")]
            "pulseaudio" => Output::PulseAudio,
            #[cfg(target_os = "linux")]
            "jack" => Output::Jack,
            _ => Output::Automatic,
        }
    }

    /// Opens the output. `lost` becomes true when it stops for good (sound
    /// server restarted, card unplugged): it must then be opened again.
    pub fn open(self, lost: &Arc<AtomicBool>) -> Result<MixerDeviceSink, Box<dyn Error>> {
        let mut sink = self.open_named(lost).map_err(|error| match self {
            Output::Automatic => format!("the audio output does not open: {error}"),
            #[cfg(target_os = "linux")]
            Output::Alsa => format!("ALSA: {error}"),
            #[cfg(target_os = "linux")]
            Output::PulseAudio => format!("PulseAudio: {error}"),
            #[cfg(target_os = "linux")]
            Output::Jack => format!("JACK: {error}"),
        })?;
        sink.log_on_drop(false);
        Ok(sink)
    }

    #[cfg(target_os = "linux")]
    fn open_named(self, lost: &Arc<AtomicBool>) -> Result<MixerDeviceSink, Box<dyn Error>> {
        let alsa = || cpal::host_from_id(cpal::HostId::Alsa);
        let pulse = || open_default(&cpal::host_from_id(cpal::HostId::PulseAudio)?, lost);
        match self {
            Output::Automatic => {
                let alsa = alsa()?;
                open_default(&alsa, lost)
                    .or_else(|error| pulse().or_else(|_| open_any(&alsa, lost).ok_or(error)))
            }
            Output::Alsa => {
                let alsa = alsa()?;
                open_default(&alsa, lost).or_else(|error| open_any(&alsa, lost).ok_or(error))
            }
            Output::PulseAudio => pulse(),
            Output::Jack => open_jack(lost),
        }
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn open_named(self, lost: &Arc<AtomicBool>) -> Result<MixerDeviceSink, Box<dyn Error>> {
        let host = cpal::default_host();
        open_default(&host, lost).or_else(|error| open_any(&host, lost).ok_or(error))
    }
}

fn open_default(
    host: &cpal::Host,
    lost: &Arc<AtomicBool>,
) -> Result<MixerDeviceSink, Box<dyn Error>> {
    let device = host
        .default_output_device()
        .ok_or("no audio output available")?;
    Ok(DeviceSinkBuilder::from_device(device)?
        .with_error_callback(on_error(lost))
        .open_stream()?)
}

/// The first output that opens, when the default one does not.
fn open_any(host: &cpal::Host, lost: &Arc<AtomicBool>) -> Option<MixerDeviceSink> {
    host.output_devices()
        .ok()?
        // ALSA's "null" takes the sound and plays nothing.
        .filter(|device| {
            device
                .description()
                .is_ok_and(|d| d.driver().is_some_and(|driver| driver != "null"))
        })
        .find_map(|device| {
            DeviceSinkBuilder::from_device(device)
                .ok()?
                .with_error_callback(on_error(lost))
                .open_sink_or_fallback()
                .ok()
        })
}

#[cfg(target_os = "linux")]
fn open_jack(lost: &Arc<AtomicBool>) -> Result<MixerDeviceSink, Box<dyn Error>> {
    let device = cpal::host_from_id(cpal::HostId::Jack)?
        .default_output_device()
        .ok_or("the server does not answer")?;
    Ok(DeviceSinkBuilder::from_device(device)?
        // JACK refuses any size but the server's, and rodio asks for 50 ms.
        .with_buffer_size(cpal::BufferSize::Default)
        .with_error_callback(on_error(lost))
        .open_stream()?)
}

/// Errors of no precise kind after which an output counts as lost. ALSA
/// gives one endlessly once PipeWire has stopped, keeping a core busy.
const TOO_MANY_ERRORS: u32 = 10;

fn on_error(lost: &Arc<AtomicBool>) -> impl FnMut(CpalError) + Clone + Send + 'static {
    let lost = Arc::clone(lost);
    let mut unexplained = 0;
    move |error| {
        // Said once: what follows repeats it until the output is closed.
        if lost.load(Ordering::Relaxed) || unexplained >= TOO_MANY_ERRORS {
            return;
        }
        if error.kind() == CpalErrorKind::BackendError {
            unexplained += 1;
        }
        if ends_the_output(error.kind()) || unexplained >= TOO_MANY_ERRORS {
            eprintln!("Audio output lost: {error}");
            lost.store(true, Ordering::Relaxed);
        } else if !matches!(
            error.kind(),
            CpalErrorKind::DeviceChanged | CpalErrorKind::RealtimeDenied
        ) {
            eprintln!("Audio output: {error}");
        }
    }
}

fn ends_the_output(kind: CpalErrorKind) -> bool {
    matches!(
        kind,
        CpalErrorKind::DeviceNotAvailable
            | CpalErrorKind::HostUnavailable
            | CpalErrorKind::StreamInvalidated
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_choice_names_its_own_output() {
        let outputs: Vec<Output> = choices().iter().map(|c| Output::from_id(c.id)).collect();
        for (i, output) in outputs.iter().enumerate() {
            assert!(!outputs[..i].contains(output), "{output:?} twice");
        }
    }

    #[test]
    fn a_choice_unknown_here_is_the_automatic_one() {
        assert_eq!(Output::from_id("coreaudio"), Output::Automatic);
    }

    #[test]
    fn an_error_repeated_ends_the_output_a_single_one_does_not() {
        let lost = Arc::new(AtomicBool::new(false));
        let mut report = on_error(&lost);
        report(CpalError::from(CpalErrorKind::BackendError));
        assert!(!lost.load(Ordering::Relaxed));
        for _ in 0..TOO_MANY_ERRORS {
            report(CpalError::from(CpalErrorKind::BackendError));
        }
        assert!(lost.load(Ordering::Relaxed));
    }

    #[test]
    fn a_glitch_does_not_end_the_output() {
        assert!(!ends_the_output(CpalErrorKind::Xrun));
        assert!(!ends_the_output(CpalErrorKind::DeviceChanged));
        assert!(ends_the_output(CpalErrorKind::StreamInvalidated));
        assert!(ends_the_output(CpalErrorKind::DeviceNotAvailable));
    }
}
