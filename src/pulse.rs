// The tempo of a loop from its sound, as a last resort when neither its
// name, its ACID chunk nor a value set by hand gives it. A loop lasts a whole
// number of beats: its length gives a short list of possible tempos (2.5 s:
// 72, 96, 120, 144…), and the one whose pulse best matches the sound's
// attacks wins. Fed during the waveform's decoding, nothing more is read.
//
// A sound longer than a loop can be (a piece of music) has its tempo found
// from its pulse alone (`Onsets::steady_tempo`): each block of 30 s goes
// through bpm-key's estimator and the blocks vote. Measured within 4 %: right
// 78.5 % of the time on the 664 two-minute pieces of GiantSteps Tempo
// (electronic music) and 80.3 % on 198 pieces rendered from MIDI files of
// steady tempo (pop and rock), right or at another octave 93.2 % and 97.5 %;
// the pulse of samplz alone gave 50.6 % and 76.8 %, often taking a 128 for
// an 85 (2:3).
//
// Measured on the 1670 loops of the Linux library whose name gives the tempo
// (see docs/NOTES.md): right 62.9 % of the time, half or double 15.1 %; the
// tempo from the length alone was right 44.1 % of the times it answered.
// The octave is the hard part: a dub groove labelled 140 is as much a 70,
// and the sound does not say which the pack's author chose.

/// Samples per step of the attack envelope: 5.8 ms at 44.1 kHz.
const HOP: usize = 256;

/// The smallest rise of the envelope (in nepers of energy, about 0.4 dB)
/// counted as an attack when deciding whether a sound has a pulse at all.
const MIN_ATTACK: f32 = 0.1;

/// The longest loop looked at: 64 beats at 60 BPM. Longer, the sound is a
/// piece of music rather than a loop: its length says nothing of its tempo,
/// found from its pulse alone (`Onsets::steady_tempo`).
pub const MAX_SECONDS: f64 = 64.0;

/// The envelope stops growing there (a recording of hours would otherwise
/// fill memory): 20 minutes, under a megabyte.
const MAX_ENVELOPE_SECONDS: f64 = 1200.0;

/// The length of each block of a long sound its tempo is looked for in:
/// that of the clips bpm-key is tuned on.
const PULSE_SECONDS: f64 = 30.0;

/// The attack envelope of a sound, built frame by frame: the rises of
/// energy in three bands (below 200 Hz, up to 2 kHz, above).
pub struct Onsets {
    sample_rate: f64,
    low_coefficient: f32,
    mid_coefficient: f32,
    low: f32,
    mid: f32,
    energy: [f32; 3],
    previous: [f32; 3],
    in_hop: usize,
    frames: usize,
    envelope: Vec<f32>,
    /// The level of each step (the logarithm of its energy, every band
    /// together): an attack is one only well above the sound's floor.
    levels: Vec<f32>,
    /// The frames of the block of `PULSE_SECONDS` being filled, given to
    /// bpm-key once full: a sound is never kept whole.
    block: Vec<f32>,
    /// The tempo bpm-key found in each full block, with its confidence.
    block_tempos: Vec<(f64, f32)>,
}

/// The smallest rise of the envelope shown as an attack on the waveform (in
/// nepers of energy, the three bands added: about 9 dB in one of them).
const CLEAR_ATTACK: f32 = 2.0;

/// The sound's level itself rises by at least this at an attack, over the
/// steps just before it (in nepers of energy, about 6 dB): in a tail, one
/// band may rise while the sound as a whole keeps falling.
const LEVEL_RISE: f32 = 1.4;

/// An attack is at least this far below the loudest step, in nepers of
/// energy (40 dB): under it, the rises are those of a tail's noise.
const ATTACK_FLOOR: f32 = 9.2;

/// Two attacks closer than this are one (a flam, the bands of one hit
/// rising a step apart).
const ATTACK_GAP_SECONDS: f64 = 0.06;

/// No more attacks than this for one sound: beyond, marks would hide the
/// waveform.
const MAX_ATTACKS: usize = 256;

impl Onsets {
    pub fn new(sample_rate: u32) -> Self {
        let rate = f64::from(sample_rate);
        let coefficient =
            |cutoff: f64| (1.0 - (-2.0 * std::f64::consts::PI * cutoff / rate).exp()) as f32;
        Onsets {
            sample_rate: rate,
            low_coefficient: coefficient(200.0),
            mid_coefficient: coefficient(2000.0),
            low: 0.0,
            mid: 0.0,
            energy: [0.0; 3],
            previous: [0.0; 3],
            in_hop: 0,
            frames: 0,
            envelope: Vec::new(),
            levels: Vec::new(),
            block: Vec::new(),
            block_tempos: Vec::new(),
        }
    }

    /// One frame of sound, its channels mixed.
    pub fn push(&mut self, sample: f32) {
        self.frames += 1;
        if self.frames as f64 > MAX_ENVELOPE_SECONDS * self.sample_rate {
            return;
        }
        self.block.push(sample);
        if self.block.len() as f64 >= PULSE_SECONDS * self.sample_rate {
            if let Some(tempo) = block_tempo(&self.block, self.sample_rate as u32) {
                self.block_tempos.push(tempo);
            }
            self.block.clear();
        }
        self.low += self.low_coefficient * (sample - self.low);
        self.mid += self.mid_coefficient * (sample - self.mid);
        let bands = [self.low, self.mid - self.low, sample - self.mid];
        for (energy, band) in self.energy.iter_mut().zip(bands) {
            *energy += band * band;
        }
        self.in_hop += 1;
        if self.in_hop < HOP {
            return;
        }
        let mut rise = 0.0;
        let total: f32 = self.energy.iter().sum();
        self.levels.push((total / HOP as f32 + 1e-10).ln());
        for (energy, previous) in self.energy.iter_mut().zip(self.previous.iter_mut()) {
            let level = (*energy / HOP as f32 + 1e-10).ln();
            rise += (level - *previous).max(0.0);
            *previous = level;
            *energy = 0.0;
        }
        // The first step has nothing before it: its rise is meaningless.
        self.envelope
            .push(if self.envelope.is_empty() { 0.0 } else { rise });
        self.in_hop = 0;
    }

    /// Where the sound's attacks are, in seconds from its start, to cut it
    /// into regions on the waveform: the steps whose rise is clear, the
    /// highest of its neighbours, and well above the sound's floor. The
    /// sound's own start is not one. Nothing past the first `MAX_SECONDS`.
    pub fn attacks(&self) -> Vec<f32> {
        let steps = (MAX_SECONDS * self.sample_rate / HOP as f64) as usize;
        let steps = steps.min(self.envelope.len());
        let loudest = self.levels[..steps]
            .iter()
            .copied()
            .fold(f32::MIN, f32::max);
        let gap = (ATTACK_GAP_SECONDS * self.sample_rate / HOP as f64).ceil() as usize;
        let mut attacks: Vec<usize> = Vec::new();
        for (step, &rise) in self.envelope[..steps].iter().enumerate() {
            if rise < CLEAR_ATTACK || self.levels[step] < loudest - ATTACK_FLOOR {
                continue;
            }
            // The level reached in this step or the next (an attack begun
            // late in its step), against the quietest of the three before.
            let before = self.levels[step.saturating_sub(3)..step]
                .iter()
                .copied()
                .fold(f32::MAX, f32::min);
            let reached = self.levels[step..(step + 2).min(steps)]
                .iter()
                .copied()
                .fold(f32::MIN, f32::max);
            if reached - before < LEVEL_RISE {
                continue;
            }
            match attacks.last().copied() {
                // The same attack still rising: its start is kept, as is
                // its strongest step to compare the next one with.
                Some(last) if step - last < gap => {}
                _ if step < gap => {}
                _ => attacks.push(step),
            }
            if attacks.len() == MAX_ATTACKS {
                break;
            }
        }
        attacks
            .into_iter()
            .map(|step| (step as f64 * HOP as f64 / self.sample_rate) as f32)
            .collect()
    }

    /// The sound's tempo, rounded: a loop's among those its length allows,
    /// a longer sound's from its pulse alone. `None` for a sound too short
    /// or without a pulse.
    pub fn tempo(&self) -> Option<u32> {
        let seconds = self.frames as f64 / self.sample_rate;
        if seconds > MAX_SECONDS {
            return self.steady_tempo();
        }
        if self.envelope.len() < 8 {
            return None;
        }
        // No attack (silence) or only the sound's start (a steady drone, whose
        // filters settle during the first steps, and whose level wobbles a
        // little from step to step): every tempo would score about alike,
        // and the likelihood alone would choose one for nothing.
        let clear_rises = self.envelope.iter().filter(|&&rise| rise > MIN_ATTACK);
        if clear_rises.count() < 2 {
            return None;
        }
        // What stands above the mean: the attacks.
        let mean = self.envelope.iter().sum::<f32>() / self.envelope.len() as f32;
        let attacks: Vec<f32> = self.envelope.iter().map(|v| (v - mean).max(0.0)).collect();
        let steps_per_second = self.sample_rate / HOP as f64;
        let mut best: Option<(f32, f64)> = None;
        for beats in 1..=64u32 {
            let tempo = 60.0 * f64::from(beats) / seconds;
            if !(60.0..=200.0).contains(&tempo) {
                continue;
            }
            let period = 60.0 / tempo * steps_per_second;
            let pulse = autocorrelation(&attacks, period)
                + 0.1 * on_grid(&attacks, period)
                + 0.5 * autocorrelation(&attacks, period / 2.0);
            let score = pulse * likelihood(beats, tempo);
            if best.is_none_or(|(best_score, _)| score > best_score) {
                best = Some((score, tempo));
            }
        }
        best.map(|(_, tempo)| tempo.round() as u32)
    }

    /// The tempo of a sound too long to be a loop, a piece of music: the
    /// one most of its blocks of `PULSE_SECONDS` give (`vote`). A sound
    /// without attacks (a drone, silence) has none, whatever period bpm-key
    /// finds in its noise.
    fn steady_tempo(&self) -> Option<u32> {
        let attacks = self.envelope.iter().filter(|&&rise| rise > MIN_ATTACK);
        if attacks.count() < 24 {
            return None;
        }
        vote(&self.block_tempos).map(|tempo| tempo.round() as u32)
    }
}

/// The tempo bpm-key finds in a block of sound and how sure it is, with its
/// own preference between octaves (around 140, 1.3 octave wide), which
/// measured better than samplz's on pieces of music.
fn block_tempo(block: &[f32], sample_rate: u32) -> Option<(f64, f32)> {
    use bpm_key::advanced::{estimate_tempo, onset_envelope, resample, stft};
    let rate = bpm_key::ANALYSIS_RATE;
    let sound = resample(block, sample_rate, rate);
    let spectrogram = stft(&sound, rate as f32, 1024, 256);
    let envelope = onset_envelope(&spectrogram);
    let prior = bpm_key::Config::default()
        .tempo_prior()
        .map(|(bpm, octaves)| bpm_key::advanced::Prior { bpm, octaves });
    let tempo = estimate_tempo(&envelope, spectrogram.fps(), prior)?;
    Some((f64::from(tempo.bpm), tempo.confidence))
}

/// The tempo most blocks agree on, each counting for its confidence, those
/// within 2 % of one another counting together: a break or an
/// introduction without a beat is outvoted. `None` without a block.
fn vote(tempos: &[(f64, f32)]) -> Option<f64> {
    let near = |a: f64, b: f64| (a - b).abs() <= 0.02 * b;
    let weight = |tempo: f64| -> f32 {
        tempos
            .iter()
            .filter(|(other, _)| near(*other, tempo))
            .map(|(_, confidence)| confidence)
            .sum()
    };
    let (winner, _) = tempos
        .iter()
        .map(|(tempo, _)| (*tempo, weight(*tempo)))
        .max_by(|a, b| a.1.total_cmp(&b.1))?;
    let agreeing = tempos.iter().filter(|(tempo, _)| near(*tempo, winner));
    let (sum, total) = agreeing.fold((0.0, 0.0), |(sum, total), (tempo, confidence)| {
        (
            sum + tempo * f64::from(*confidence),
            total + f64::from(*confidence),
        )
    });
    (total > 0.0).then(|| sum / total)
}

/// How usual a tempo is: around 110, within about `width` octaves.
fn usual(tempo: f64, width: f64) -> f32 {
    let octaves = (tempo / 110.0).log2();
    (-(octaves * octaves) / (2.0 * width * width)).exp() as f32
}

/// How usual a loop of `beats` beats at `tempo` is: tempos around 110
/// (within about half an octave), a number of beats in whole bars of four,
/// better a power of two. These choose between octaves, which the sound
/// alone cannot.
fn likelihood(beats: u32, tempo: f64) -> f32 {
    let mut likelihood = usual(tempo, 0.4);
    if beats.is_multiple_of(4) {
        likelihood *= 1.3;
    }
    if beats.is_power_of_two() {
        likelihood *= 1.2;
    }
    likelihood
}

/// The envelope at a fractional step, the loop going round.
fn at(envelope: &[f32], position: f64) -> f32 {
    let length = envelope.len();
    let position = position.rem_euclid(length as f64);
    let index = position.floor() as usize;
    let fraction = (position - position.floor()) as f32;
    envelope[index % length] * (1.0 - fraction) + envelope[(index + 1) % length] * fraction
}

/// How much the attacks repeat after `lag` steps, from 0 to 1, round the
/// loop.
fn autocorrelation(envelope: &[f32], lag: f64) -> f32 {
    let norm: f32 = envelope.iter().map(|v| v * v).sum::<f32>() + 1e-9;
    let sum: f32 = envelope
        .iter()
        .enumerate()
        .map(|(step, value)| value * at(envelope, step as f64 + lag))
        .sum();
    sum / norm
}

/// How strong the attacks are on the beats counted from the loop's start,
/// against their mean.
fn on_grid(envelope: &[f32], period: f64) -> f32 {
    let mean = envelope.iter().sum::<f32>() / envelope.len() as f32 + 1e-9;
    let beats = (envelope.len() as f64 / period).round().max(1.0) as usize;
    let sum: f32 = (0..beats)
        .map(|beat| {
            let centre = beat as f64 * period;
            (-2..=2)
                .map(|offset| at(envelope, centre + f64::from(offset)))
                .fold(0.0, f32::max)
        })
        .sum();
    sum / beats as f32 / mean
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A click on every beat, louder on the first of each bar of four, and
    /// a quieter one between beats, as a hi-hat would.
    fn clicks(tempo: f64, beats: u32) -> Onsets {
        let rate = 44_100;
        let mut onsets = Onsets::new(rate);
        let beat = 60.0 / tempo * f64::from(rate);
        let length = (beat * f64::from(beats)) as usize;
        for frame in 0..length {
            let in_beat = frame as f64 % beat;
            let in_half = frame as f64 % (beat / 2.0);
            let index = (frame as f64 / beat) as u32;
            let sample = if in_beat < 400.0 {
                let level = if index.is_multiple_of(4) { 0.9 } else { 0.6 };
                level * ((frame as f32) * 0.3).sin()
            } else if in_half < 200.0 {
                0.2 * ((frame as f32) * 1.7).sin()
            } else {
                0.0
            };
            onsets.push(sample);
        }
        onsets
    }

    #[test]
    fn a_long_sound_has_the_tempo_of_its_pulse() {
        // 90 s and more: too long to be a loop, whatever its length says.
        for tempo in [84.0, 103.0, 140.0] {
            let beats = (tempo * 1.6) as u32;
            let found = clicks(tempo, beats).tempo();
            assert_eq!(found, Some(tempo as u32), "{tempo}");
        }
        // Cut anywhere, not on a beat: the length counts for nothing.
        let mut cut = clicks(120.0, 200);
        cut.frames -= 7000;
        assert_eq!(cut.tempo(), Some(120));
    }

    #[test]
    fn a_long_sound_without_a_pulse_has_no_tempo() {
        let rate = 44_100;
        let mut drone = Onsets::new(rate);
        let mut silence = Onsets::new(rate);
        for frame in 0..rate * 90 {
            drone.push(0.5 * (frame as f32 * 0.05).sin());
            silence.push(0.0);
        }
        assert_eq!(drone.tempo(), None);
        assert_eq!(silence.tempo(), None);
    }

    #[test]
    fn the_attacks_of_a_long_sound_are_those_of_its_first_minute() {
        let attacks = clicks(120.0, 200).attacks();
        assert!(attacks.len() > 120, "{}", attacks.len());
        assert!(attacks.iter().all(|at| f64::from(*at) < MAX_SECONDS));
    }

    #[test]
    fn attacks_are_where_the_clicks_start() {
        // 120 BPM: a click every half second, a quieter one between.
        let attacks = clicks(120.0, 4).attacks();
        let expected = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75];
        assert_eq!(attacks.len(), expected.len(), "{attacks:?}");
        for (found, wanted) in attacks.iter().zip(expected) {
            // Within a step of the envelope (5.8 ms), the attack never late.
            assert!((found - wanted).abs() < 0.012, "{found} for {wanted}");
            assert!(*found <= wanted + 0.001, "{found} after {wanted}");
        }
    }

    #[test]
    fn a_steady_sound_or_silence_has_no_attack() {
        let rate = 44_100;
        let mut drone = Onsets::new(rate);
        let mut silence = Onsets::new(rate);
        for frame in 0..rate * 2 {
            drone.push(0.5 * (frame as f32 * 0.05).sin());
            silence.push(0.0);
        }
        assert!(drone.attacks().is_empty(), "{:?}", drone.attacks());
        assert!(silence.attacks().is_empty());
    }

    #[test]
    fn the_noise_of_a_tail_is_not_an_attack() {
        // A hit, then a tail 60 dB under it that wobbles.
        let rate = 44_100;
        let mut onsets = Onsets::new(rate);
        let mut random = 12345u32;
        for frame in 0..rate * 2 {
            random = random.wrapping_mul(1_103_515_245).wrapping_add(12345);
            let noise = (random >> 16) as f32 / 32_768.0 - 1.0;
            let burst = frame % 4410 < 300;
            let sample = match frame {
                22_050..=22_450 => 0.8 * (frame as f32 * 0.3).sin(),
                _ if burst => 0.0008 * noise,
                _ => 0.0,
            };
            onsets.push(sample);
        }
        let attacks = onsets.attacks();
        assert_eq!(attacks.len(), 1, "{attacks:?}");
        assert!((attacks[0] - 0.5).abs() < 0.012);
    }

    #[test]
    fn finds_the_tempo() {
        assert_eq!(clicks(120.0, 8).tempo(), Some(120));
        assert_eq!(clicks(95.0, 8).tempo(), Some(95));
        assert_eq!(clicks(140.0, 16).tempo(), Some(140));
    }

    #[test]
    fn silence_has_no_tempo() {
        let mut onsets = Onsets::new(44_100);
        for _ in 0..105_840 {
            onsets.push(0.0);
        }
        assert_eq!(onsets.tempo(), None);
    }

    #[test]
    fn too_short_or_too_long() {
        let mut short = Onsets::new(44_100);
        for _ in 0..1000 {
            short.push(0.5);
        }
        assert_eq!(short.tempo(), None);
        let mut long = Onsets::new(1000);
        for _ in 0..70_000 {
            long.push(0.0);
        }
        assert_eq!(long.tempo(), None);
    }

    fn pushed(rate: u32, samples: impl IntoIterator<Item = f32>) -> Onsets {
        let mut onsets = Onsets::new(rate);
        for sample in samples {
            onsets.push(sample);
        }
        onsets
    }

    /// A short click on every beat, at any sample rate, for `frames` frames.
    fn click_train(rate: u32, tempo: f64, frames: usize) -> Onsets {
        let beat = 60.0 / tempo * f64::from(rate);
        let click = (f64::from(rate) / 100.0) as usize;
        pushed(
            rate,
            (0..frames).map(|frame| {
                if (frame as f64 % beat) < click as f64 {
                    0.8 * ((frame as f32) * 0.3).sin()
                } else {
                    0.0
                }
            }),
        )
    }

    #[test]
    fn nothing_pushed_or_less_than_eight_steps() {
        assert_eq!(Onsets::new(44_100).tempo(), None);
        assert_eq!(pushed(44_100, [0.9]).tempo(), None);
        assert_eq!(pushed(44_100, vec![0.9; HOP - 1]).tempo(), None);
        assert_eq!(click_train(44_100, 120.0, 8 * HOP - 1).tempo(), None);
        // Eight steps, but 46 ms: every candidate tempo is far above 200.
        assert_eq!(click_train(44_100, 120.0, 8 * HOP).tempo(), None);
    }

    #[test]
    fn odd_sample_rates_do_not_panic() {
        assert_eq!(pushed(0, vec![0.5; 10_000]).tempo(), None);
        assert_eq!(Onsets::new(0).tempo(), None);
        assert_eq!(pushed(1, vec![0.5; 100]).tempo(), None);
        if let Some(tempo) = click_train(1000, 120.0, 4000).tempo() {
            assert!((60..=200).contains(&tempo), "{tempo}");
        }
    }

    #[test]
    fn non_finite_samples_do_not_panic() {
        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, f32::MAX] {
            let mut onsets = clicks(120.0, 8);
            onsets.push(bad);
            if let Some(tempo) = onsets.tempo() {
                assert!((60..=200).contains(&tempo), "{bad}: {tempo}");
            }
            let tempo = pushed(
                44_100,
                (0..176_400).map(|i| if i == 1000 { bad } else { 0.0 }),
            )
            .tempo();
            if let Some(tempo) = tempo {
                assert!((60..=200).contains(&tempo), "{bad}: {tempo}");
            }
        }
    }

    #[test]
    fn a_constant_offset_has_no_tempo() {
        // 4 s of DC: a steady sound, no attack after its start.
        assert_eq!(pushed(44_100, vec![0.5; 176_400]).tempo(), None);
    }

    #[test]
    fn a_steady_tone_has_no_tempo() {
        let tone = (0..176_400)
            .map(|i| 0.5 * (i as f32 * 2.0 * std::f32::consts::PI * 440.0 / 44_100.0).sin());
        assert_eq!(pushed(44_100, tone).tempo(), None);
    }

    #[test]
    fn click_trains_give_their_tempo_or_an_octave_of_it() {
        for tempo in (70..=180u32).step_by(5) {
            for beats in [4, 8, 16] {
                let frames = (60.0 / f64::from(tempo) * 44_100.0 * f64::from(beats)) as usize;
                let found = click_train(44_100, f64::from(tempo), frames).tempo();
                let Some(found) = found else {
                    panic!("{tempo} BPM, {beats} beats: no tempo");
                };
                assert!((60..=200).contains(&found), "{tempo}: {found}");
                assert!(
                    [tempo, tempo / 2, tempo * 2u32]
                        .iter()
                        .any(|expected| expected.abs_diff(found) <= 1),
                    "{tempo} BPM, {beats} beats: {found}"
                );
            }
        }
    }

    #[test]
    fn the_longest_loop_looked_at() {
        let rate = 4000;
        // 64 beats at 60 BPM, 64 s: the only candidate is 60.
        assert_eq!(
            click_train(rate, 60.0, 64 * rate as usize).tempo(),
            Some(60)
        );
        // A frame more: no longer a loop, its tempo is its pulse's, which
        // is as much a 120.
        let longer = click_train(rate, 60.0, 64 * rate as usize + 1).tempo();
        assert!(matches!(longer, Some(60 | 120)), "{longer:?}");
    }

    #[test]
    fn the_same_sound_gives_the_same_tempo() {
        assert_eq!(clicks(97.0, 8).tempo(), clicks(97.0, 8).tempo());
    }
}
