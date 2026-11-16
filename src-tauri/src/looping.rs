// "Play loop" switched while the sound plays: a rodio source that, at the
// end of its sound, seeks it back to the start when the shared switch is on,
// and ends otherwise. rodio's own `build_looped` decides once, when the
// decoder is built: switching the box had to start the sound again.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use rodio::Source;
use rodio::source::SeekError;

pub struct Looping<S> {
    input: S,
    switch: Arc<AtomicBool>,
    /// Where each round starts again: the start of the sound, or of the
    /// regions played.
    from: Duration,
}

impl<S: Source> Looping<S> {
    pub fn new(input: S, switch: Arc<AtomicBool>) -> Self {
        Looping {
            input,
            switch,
            from: Duration::ZERO,
        }
    }

    pub fn starting_at(mut self, from: Duration) -> Self {
        self.from = from;
        self
    }

    pub fn inner(&self) -> &S {
        &self.input
    }
}

impl<S: Source> Iterator for Looping<S> {
    type Item = rodio::Sample;

    fn next(&mut self) -> Option<rodio::Sample> {
        if let Some(sample) = self.input.next() {
            return Some(sample);
        }
        // A format that cannot seek ends there, as an empty sound does
        // (looping it would never give a sample back).
        if !self.switch.load(Ordering::Relaxed) || self.input.try_seek(self.from).is_err() {
            return None;
        }
        self.input.next()
    }
}

impl<S: Source> Source for Looping<S> {
    fn current_span_len(&self) -> Option<usize> {
        self.input.current_span_len()
    }

    fn channels(&self) -> rodio::ChannelCount {
        self.input.channels()
    }

    fn sample_rate(&self) -> rodio::SampleRate {
        self.input.sample_rate()
    }

    fn total_duration(&self) -> Option<Duration> {
        None
    }

    fn try_seek(&mut self, position: Duration) -> Result<(), SeekError> {
        self.input.try_seek(position)
    }
}

/// A sound cut after a length (a region of the waveform played alone),
/// counted from the last seek: the player seeks to the region's start right
/// after taking the sound. `None`: the whole sound.
pub struct Limited<S> {
    input: S,
    /// Samples (every channel) the length holds, and those left to play.
    length: Option<u64>,
    left: Option<u64>,
}

impl<S: Source> Limited<S> {
    pub fn new(input: S, length: Option<Duration>) -> Self {
        let length = length.map(|length| {
            let frames =
                (length.as_secs_f64() * f64::from(input.sample_rate().get())).round() as u64;
            frames * u64::from(input.channels().get())
        });
        Limited {
            input,
            length,
            left: length,
        }
    }

    pub fn inner(&self) -> &S {
        &self.input
    }
}

impl<S: Source> Iterator for Limited<S> {
    type Item = rodio::Sample;

    fn next(&mut self) -> Option<rodio::Sample> {
        if let Some(left) = &mut self.left {
            if *left == 0 {
                return None;
            }
            *left -= 1;
        }
        self.input.next()
    }
}

impl<S: Source> Source for Limited<S> {
    fn current_span_len(&self) -> Option<usize> {
        // A span never goes past the end of the region.
        match (self.input.current_span_len(), self.left) {
            (Some(span), Some(left)) => Some(span.min(usize::try_from(left).unwrap_or(usize::MAX))),
            (span, None) => span,
            (None, Some(left)) => Some(usize::try_from(left).unwrap_or(usize::MAX)),
        }
    }

    fn channels(&self) -> rodio::ChannelCount {
        self.input.channels()
    }

    fn sample_rate(&self) -> rodio::SampleRate {
        self.input.sample_rate()
    }

    fn total_duration(&self) -> Option<Duration> {
        None
    }

    fn try_seek(&mut self, position: Duration) -> Result<(), SeekError> {
        self.input.try_seek(position)?;
        self.left = self.length;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;
    use std::num::NonZero;

    fn ramp() -> SamplesBuffer {
        SamplesBuffer::new(
            NonZero::new(1).unwrap(),
            NonZero::new(44_100).unwrap(),
            vec![0.1, 0.2, 0.3],
        )
    }

    #[test]
    fn off_it_plays_once() {
        let out: Vec<f32> = Looping::new(ramp(), Arc::new(AtomicBool::new(false))).collect();
        assert_eq!(out, [0.1, 0.2, 0.3]);
    }

    #[test]
    fn switched_while_playing_takes_effect_at_the_end() {
        let switch = Arc::new(AtomicBool::new(false));
        let mut looping = Looping::new(ramp(), Arc::clone(&switch));
        assert_eq!(looping.next(), Some(0.1));
        // Switched on: the sound goes on where it was, then round again.
        switch.store(true, Ordering::Relaxed);
        let round: Vec<f32> = looping.by_ref().take(5).collect();
        assert_eq!(round, [0.2, 0.3, 0.1, 0.2, 0.3]);
        // Off: the round playing ends, nothing after it.
        switch.store(false, Ordering::Relaxed);
        assert_eq!(looping.next(), None);
    }

    #[test]
    fn the_position_back_to_zero_at_each_round() {
        // 44 100 samples of a second, round twice and a half.
        let second = SamplesBuffer::new(
            NonZero::new(1).unwrap(),
            NonZero::new(44_100).unwrap(),
            vec![0.0; 44_100],
        );
        let mut looping = Looping::new(second.track_position(), Arc::new(AtomicBool::new(true)));
        looping.by_ref().take(44_100 * 2 + 22_050).for_each(drop);
        let at = looping.inner().get_pos().as_secs_f64();
        assert!((at - 0.5).abs() < 0.01, "at {at} s");
    }

    #[test]
    fn a_region_ends_after_its_length_counted_from_the_seek() {
        // Ten samples a second: one sample is a tenth of a second.
        let ramp = || {
            SamplesBuffer::new(
                NonZero::new(1).unwrap(),
                NonZero::new(10).unwrap(),
                (0..10).map(|i| i as f32).collect::<Vec<f32>>(),
            )
        };
        let mut region = Limited::new(ramp(), Some(Duration::from_millis(300)));
        region.try_seek(Duration::from_millis(400)).unwrap();
        let played: Vec<f32> = region.by_ref().collect();
        assert_eq!(played, [4.0, 5.0, 6.0]);
        // No length: the whole sound.
        let whole: Vec<f32> = Limited::new(ramp(), None).collect();
        assert_eq!(whole.len(), 10);
        // A region reaching past the end stops with the sound.
        let mut past = Limited::new(ramp(), Some(Duration::from_secs(5)));
        past.try_seek(Duration::from_millis(800)).unwrap();
        assert_eq!(past.collect::<Vec<f32>>(), [8.0, 9.0]);
    }

    #[test]
    fn regions_go_round_from_their_start() {
        let ramp = SamplesBuffer::new(
            NonZero::new(1).unwrap(),
            NonZero::new(10).unwrap(),
            (0..10).map(|i| i as f32).collect::<Vec<f32>>(),
        );
        let mut regions = Limited::new(ramp, Some(Duration::from_millis(300)));
        regions.try_seek(Duration::from_millis(400)).unwrap();
        let looping = Looping::new(regions, Arc::new(AtomicBool::new(true)))
            .starting_at(Duration::from_millis(400));
        let played: Vec<f32> = looping.take(7).collect();
        assert_eq!(played, [4.0, 5.0, 6.0, 4.0, 5.0, 6.0, 4.0]);
    }

    #[test]
    fn an_empty_sound_ends_even_on() {
        let empty = SamplesBuffer::new(
            NonZero::new(1).unwrap(),
            NonZero::new(44_100).unwrap(),
            vec![],
        );
        let mut looping = Looping::new(empty, Arc::new(AtomicBool::new(true)));
        assert_eq!(looping.next(), None);
    }
}
