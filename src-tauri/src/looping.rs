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
}

impl<S: Source> Looping<S> {
    pub fn new(input: S, switch: Arc<AtomicBool>) -> Self {
        Looping { input, switch }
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
        if !self.switch.load(Ordering::Relaxed) || self.input.try_seek(Duration::ZERO).is_err() {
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
