//! The audio output a sound is played through: a device (speakers, headphones,
//! an audio interface), reached through a driver. Only Linux has several
//! drivers.

use std::error::Error;
use std::str::FromStr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use rodio::cpal::{self, DeviceId, traits::HostTrait};
use rodio::{CpalError, CpalErrorKind, DeviceSinkBuilder, DeviceTrait, MixerDeviceSink};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Output {
    pub driver: Driver,
    /// The `id` of one of `devices`; none follows the system's default output.
    pub device: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Driver {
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

/// A driver or a device the user can choose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Choice {
    pub id: String,
    pub name: String,
}

/// The drivers to choose from; none where there is a single one.
pub fn drivers() -> Vec<Choice> {
    #[cfg(target_os = "linux")]
    let drivers = [
        ("automatic", "Automatic"),
        ("alsa", "ALSA"),
        ("pulseaudio", "PulseAudio or PipeWire"),
        ("jack", "JACK"),
    ];
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let drivers: [(&str, &str); 0] = [];
    drivers
        .iter()
        .map(|(id, name)| Choice {
            id: id.to_string(),
            name: name.to_string(),
        })
        .collect()
}

impl Driver {
    /// The driver a choice's `id` names; an unknown one is `Automatic`.
    pub fn from_id(id: &str) -> Self {
        match id {
            #[cfg(target_os = "linux")]
            "alsa" => Driver::Alsa,
            #[cfg(target_os = "linux")]
            "pulseaudio" => Driver::PulseAudio,
            #[cfg(target_os = "linux")]
            "jack" => Driver::Jack,
            _ => Driver::Automatic,
        }
    }

    /// The devices connected now. None where there is nothing to choose:
    /// Linux's automatic driver follows the system, and JACK's sounds are
    /// routed in JACK.
    pub fn devices(self) -> Result<Vec<Choice>, Box<dyn Error>> {
        if !self.lists_devices() {
            return Ok(Vec::new());
        }
        let mut found: Vec<Choice> = Vec::new();
        for device in self.host()?.output_devices()? {
            let (Ok(id), Ok(description)) = (device.id(), device.description()) else {
                continue;
            };
            let choice = Choice {
                id: id.to_string(),
                name: description.name().to_string(),
            };
            if self.offers(&choice.id) && !found.contains(&choice) {
                found.push(choice);
            }
        }
        Ok(found)
    }

    #[cfg(target_os = "linux")]
    pub fn lists_devices(self) -> bool {
        !matches!(self, Driver::Automatic | Driver::Jack)
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub fn lists_devices(self) -> bool {
        true
    }

    /// ALSA lists each card under some twenty names: kept are one for its
    /// main output and its digital ones, by the card's name, its number
    /// changing with what is plugged in.
    #[cfg(target_os = "linux")]
    fn offers(self, id: &str) -> bool {
        self != Driver::Alsa
            || ["sysdefault:CARD=", "hdmi:CARD=", "iec958:CARD="]
                .iter()
                .any(|kind| id.starts_with(&format!("alsa:{kind}")))
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn offers(self, _id: &str) -> bool {
        true
    }

    #[cfg(target_os = "linux")]
    fn host(self) -> Result<cpal::Host, CpalError> {
        cpal::host_from_id(match self {
            Driver::Automatic | Driver::Alsa => cpal::HostId::Alsa,
            Driver::PulseAudio => cpal::HostId::PulseAudio,
            Driver::Jack => cpal::HostId::Jack,
        })
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn host(self) -> Result<cpal::Host, CpalError> {
        Ok(cpal::default_host())
    }

    fn open(self, lost: &Arc<AtomicBool>) -> Result<MixerDeviceSink, Box<dyn Error>> {
        #[cfg(target_os = "linux")]
        match self {
            Driver::PulseAudio => return open_default(&self.host()?, lost),
            Driver::Jack => return open_jack(&self.host()?, lost),
            Driver::Automatic | Driver::Alsa => {}
        }
        let host = self.host()?;
        let opened = open_default(&host, lost);
        #[cfg(target_os = "linux")]
        let opened = opened.or_else(|error| match self {
            Driver::Automatic => Driver::PulseAudio.open(lost).map_err(|_| error),
            _ => Err(error),
        });
        opened.or_else(|error| open_any(&host, lost).ok_or(error))
    }
}

impl Output {
    /// Opens the output. `lost` becomes true when it stops for good (sound
    /// server restarted, card unplugged): it must then be opened again.
    pub fn open(&self, lost: &Arc<AtomicBool>) -> Result<MixerDeviceSink, Box<dyn Error>> {
        let opened = match &self.device {
            Some(id) => open_device(&self.driver.host()?, id, lost),
            None => self.driver.open(lost),
        };
        let mut sink = opened.map_err(|error| match self.driver {
            Driver::Automatic => format!("The audio output does not open: {error}"),
            #[cfg(target_os = "linux")]
            Driver::Alsa => format!("ALSA: {error}"),
            #[cfg(target_os = "linux")]
            Driver::PulseAudio => format!("PulseAudio: {error}"),
            #[cfg(target_os = "linux")]
            Driver::Jack => format!("JACK: {error}"),
        })?;
        sink.log_on_drop(false);
        Ok(sink)
    }

    /// Whether the device chosen is there.
    pub fn is_connected(&self) -> bool {
        self.device.as_ref().is_none_or(|id| {
            self.driver
                .devices()
                .is_ok_and(|devices| devices.iter().any(|device| device.id == *id))
        })
    }
}

fn open_device(
    host: &cpal::Host,
    id: &str,
    lost: &Arc<AtomicBool>,
) -> Result<MixerDeviceSink, Box<dyn Error>> {
    let device = DeviceId::from_str(id)
        .ok()
        .and_then(|id| host.device_by_id(&id))
        .ok_or("the device chosen is not connected")?;
    Ok(DeviceSinkBuilder::from_device(device)?
        .with_error_callback(on_error(lost))
        .open_stream()?)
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
                .is_ok_and(|description| description.driver() != Some("null"))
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
fn open_jack(host: &cpal::Host, lost: &Arc<AtomicBool>) -> Result<MixerDeviceSink, Box<dyn Error>> {
    let device = host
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
    fn each_choice_names_its_own_driver() {
        let drivers: Vec<Driver> = drivers().iter().map(|c| Driver::from_id(&c.id)).collect();
        for (i, driver) in drivers.iter().enumerate() {
            assert!(!drivers[..i].contains(driver), "{driver:?} twice");
        }
    }

    #[test]
    fn a_driver_unknown_here_is_the_automatic_one() {
        assert_eq!(Driver::from_id("coreaudio"), Driver::Automatic);
    }

    #[test]
    fn a_device_gone_does_not_open_nor_counts_as_connected() {
        let gone = Output {
            driver: Driver::Automatic,
            device: Some("gone".to_string()),
        };
        assert!(!gone.is_connected());
        assert!(gone.open(&Arc::default()).is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn alsa_offers_a_card_by_its_name_once() {
        assert!(Driver::Alsa.offers("alsa:sysdefault:CARD=PCH"));
        assert!(Driver::Alsa.offers("alsa:hdmi:CARD=PCH,DEV=0"));
        assert!(!Driver::Alsa.offers("alsa:plughw:CARD=0,DEV=0"));
        assert!(!Driver::Alsa.offers("alsa:surround51:CARD=PCH,DEV=0"));
        assert!(!Driver::Alsa.offers("alsa:null"));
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
