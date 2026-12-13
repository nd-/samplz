// The search box's language, shared so that it can be tested without the
// interface: words found in the path or a collection's name, `#collection`,
// and the filters
// `bpm:`, `key:`, `loop:`, `type:`, `dup:` and `ext:`.

use std::collections::{HashMap, HashSet};
use std::error::Error;
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::Serialize;

use crate::{AUDIO_EXTENSIONS, SampleInfo, analysis, db, sound_type, timbre};

/// What a search asks for. A filter still being typed and not valid yet
/// (`bpm:1`, `key:`, `loop:`) filters nothing.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Query {
    /// Collections the sample must be in (`#drops`, `#track-12/drops`; see
    /// `db::search`).
    pub collections: Vec<String>,
    /// Words to find in the path or in the name of a collection holding it.
    pub words: Vec<String>,
    pub tempos: Option<RangeInclusive<u32>>,
    /// In sharps, whatever the spelling typed (`key:bbm` or `key:3A` gives "A#m").
    pub key: Option<String>,
    pub looped: Option<bool>,
    /// The samples that are the same sound as another one (`dup:yes`), or
    /// those that are not.
    pub duplicate: Option<bool>,
    /// A family (`drums`), a subtype (`kick`) or both (`guitar/electric`).
    pub sound_type: Option<String>,
    /// The file's extension, lowercase (`ext:wav`): one of `AUDIO_EXTENSIONS`.
    pub extension: Option<String>,
}

/// Reads the text of the search box.
pub fn parse(text: &str) -> Query {
    let mut query = Query::default();
    for word in text.split_whitespace() {
        let lower = word.to_lowercase();
        if let Some(value) = lower.strip_prefix("bpm:") {
            query.tempos = tempo_range(value).or(query.tempos);
            continue;
        }
        if let Some(value) = word.get(4..).filter(|_| lower.starts_with("key:")) {
            query.key = analysis::normalize_key(value).or(query.key);
            continue;
        }
        if let Some(value) = lower.strip_prefix("loop:") {
            query.looped = yes_or_no(value).or(query.looped);
            continue;
        }
        if let Some(value) = lower.strip_prefix("dup:") {
            query.duplicate = yes_or_no(value).or(query.duplicate);
            continue;
        }
        if let Some(value) = lower.strip_prefix("type:") {
            if sound_type::is_known(value) {
                query.sound_type = Some(value.to_string());
            }
            continue;
        }
        if let Some(value) = lower.strip_prefix("ext:") {
            let value = value.trim_start_matches('.');
            if AUDIO_EXTENSIONS.contains(&value) {
                query.extension = Some(value.to_string());
            }
            continue;
        }
        match word.strip_prefix('#') {
            Some("") => {} // a lone `#` while the user is still typing
            Some(name) => query.collections.push(name.to_string()),
            None => query.words.push(word.to_string()),
        }
    }
    query
}

fn yes_or_no(value: &str) -> Option<bool> {
    match value {
        "yes" | "y" | "true" | "1" => Some(true),
        "no" | "n" | "false" | "0" => Some(false),
        _ => None,
    }
}

/// `120` or `118-124`, within the tempos samples have.
fn tempo_range(value: &str) -> Option<RangeInclusive<u32>> {
    let (low, high) = value.split_once('-').unwrap_or((value, value));
    let (low, high): (u32, u32) = (low.parse().ok()?, high.parse().ok()?);
    // In either order: `bpm:150-120` is 120 to 150.
    let (low, high) = (low.min(high), low.max(high));
    // A number still being typed (`bpm:1` on the way to `bpm:120`) filters
    // nothing rather than everything.
    let tempos = analysis::MANUAL_TEMPOS;
    (tempos.contains(&low) && tempos.contains(&high)).then_some(low..=high)
}

impl Query {
    /// Whether the sample passes the filters the database cannot apply:
    /// tempo, key, loop and type are worked out at each search, not stored.
    pub fn keeps(&self, sample: &SampleInfo) -> bool {
        let tempo = self
            .tempos
            .as_ref()
            .is_none_or(|tempos| sample.bpm.is_some_and(|bpm| tempos.contains(&bpm)));
        let key = self.key.is_none() || sample.key == self.key;
        let looped = self.looped.is_none_or(|looped| sample.looped == looped);
        // `type:drums` keeps the whole family, `type:kick` the kicks only,
        // `type:electric` electric guitars and basses.
        let kind = self.sound_type.as_deref().is_none_or(|wanted| {
            sample
                .sound_type
                .as_deref()
                .is_some_and(|found| sound_type::matches(found, wanted))
        });
        let duplicate = self
            .duplicate
            .is_none_or(|wanted| sample.duplicate.is_some() == wanted);
        let extension = self
            .extension
            .as_deref()
            .is_none_or(|wanted| extension_of(&sample.path).as_deref() == Some(wanted));
        tempo && key && looped && kind && duplicate && extension
    }
}

/// A file's extension, lowercase: `Kick.WAV` is a `wav`.
pub fn extension_of(path: &Path) -> Option<String> {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_lowercase)
}

/// The samples matching the text of the search box. `favorites_only`: only
/// the favorites. `collection`: only the samples of that collection.
pub fn search(
    db: &Connection,
    text: &str,
    favorites_only: bool,
    collection: Option<i64>,
) -> Result<Vec<SampleInfo>, Box<dyn Error>> {
    search_in(
        db,
        Filters {
            text,
            favorites_only,
            collection,
            folder: None,
        },
    )
}

/// What narrows a list of samples: the text of the search box, the
/// favorites only, the samples of a collection only, and those in a folder
/// and the folders below it only (the left column's Folders). Whole folder
/// names are compared: `/lib/Kick` does not hold `/lib/Kicks/a.wav`.
#[derive(Clone, Copy, Default)]
pub struct Filters<'a> {
    pub text: &'a str,
    pub favorites_only: bool,
    pub collection: Option<i64>,
    pub folder: Option<&'a Path>,
}

/// As `search`, with every filter (see `Filters`).
pub fn search_in(db: &Connection, filters: Filters) -> Result<Vec<SampleInfo>, Box<dyn Error>> {
    let query = parse(filters.text);
    let words: Vec<&str> = query.words.iter().map(String::as_str).collect();
    let mut samples = db::search(
        db,
        &query.collections,
        &words,
        filters.favorites_only,
        filters.collection,
    )?;
    samples.retain(|sample| {
        query.keeps(sample)
            && filters
                .folder
                .is_none_or(|folder| sample.path.starts_with(folder))
    });
    Ok(samples)
}

/// What the left column counts: every sample shown, the favorites, those
/// in no collection, those that are the same sound as another one, and those
/// of each family of sound (by its id, families
/// without any left out), and those of each file extension (most first).
#[derive(Serialize, Debug, PartialEq)]
pub struct Counts {
    pub all: usize,
    pub favorites: usize,
    pub unsorted: usize,
    pub duplicates: usize,
    pub families: Vec<(String, usize)>,
    pub extensions: Vec<(String, usize)>,
}

pub fn counts(db: &Connection) -> Result<Counts, Box<dyn Error>> {
    let samples = search(db, "", false, None)?;
    let families = family_counts(samples.iter());
    let extensions = extension_counts(samples.iter());
    Ok(Counts {
        all: samples.len(),
        favorites: samples.iter().filter(|s| s.favorite).count(),
        unsorted: samples.iter().filter(|s| s.collections.is_empty()).count(),
        duplicates: samples.iter().filter(|s| s.duplicate.is_some()).count(),
        families,
        extensions,
    })
}

/// Each family of sound and how many of the samples are of it, in the
/// order they come; families without any left out.
fn family_counts<'a>(samples: impl Iterator<Item = &'a SampleInfo>) -> Vec<(String, usize)> {
    let mut families: Vec<(String, usize)> = Vec::new();
    for sample in samples {
        let Some(family) = sample
            .sound_type
            .as_deref()
            .and_then(|t| t.split('/').next())
        else {
            continue;
        };
        match families.iter_mut().find(|(id, _)| id == family) {
            Some((_, count)) => *count += 1,
            None => families.push((family.to_string(), 1)),
        }
    }
    families
}

/// Each file extension and how many of the samples have it, most first,
/// then by name.
fn extension_counts<'a>(samples: impl Iterator<Item = &'a SampleInfo>) -> Vec<(String, usize)> {
    let mut extensions: HashMap<String, usize> = HashMap::new();
    for extension in samples.filter_map(|s| extension_of(&s.path)) {
        *extensions.entry(extension).or_default() += 1;
    }
    let mut extensions: Vec<(String, usize)> = extensions.into_iter().collect();
    extensions.sort_by(|(a, x), (b, y)| y.cmp(x).then_with(|| a.cmp(b)));
    extensions
}

/// Whether a sample is in one of the Library's views: "unsorted" (in no
/// collection),
/// "duplicates" (the same sound as another one), anything else every sample.
pub fn in_view(view: &str, sample: &SampleInfo) -> bool {
    match view {
        "unsorted" => sample.collections.is_empty(),
        "duplicates" => sample.duplicate.is_some(),
        _ => true,
    }
}

/// What the left column counts: each view of the Library, collection,
/// folder, family and extension, and how many of the samples listed
/// now are in it, every filter in use applied (the search box, Favorites,
/// the open view, collection or folder): with `ext:mp3`, WAV counts none,
/// and with a collection open, the folders count its samples only.
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Facets {
    pub families: Vec<(String, usize)>,
    /// By type as stored, `family` or `family/subtype` (the type picker's
    /// subtypes); a sample of a subtype is not counted under its family here.
    pub types: Vec<(String, usize)>,
    pub extensions: Vec<(String, usize)>,
    pub library: LibraryCounts,
    /// By collection id, a sample in a collection counted in those holding
    /// it too; collections without any left out.
    pub collections: Vec<(i64, usize)>,
    /// Every folder holding samples, each with those in it and below it.
    pub folders: Vec<(PathBuf, usize)>,
}

/// The counts of the Library's views.
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct LibraryCounts {
    pub all: usize,
    pub favorites: usize,
    pub unsorted: usize,
    pub duplicates: usize,
}

pub fn facets(db: &Connection, filters: Filters, view: &str) -> Result<Facets, Box<dyn Error>> {
    let query = parse(filters.text);
    let words: Vec<&str> = query.words.iter().map(String::as_str).collect();
    // One query of the database: the filters it cannot apply are applied
    // here, each section without its own.
    let found = db::search(
        db,
        &query.collections,
        &words,
        filters.favorites_only,
        filters.collection,
    )?;
    let samples: Vec<&SampleInfo> = found
        .iter()
        .filter(|sample| {
            in_view(view, sample)
                && filters
                    .folder
                    .is_none_or(|folder| sample.path.starts_with(folder))
        })
        .filter(|sample| query.keeps(sample))
        .collect();
    let holding = db::collections_up(db)?;
    let library = LibraryCounts {
        all: samples.len(),
        favorites: samples.iter().filter(|s| s.favorite).count(),
        unsorted: samples.iter().filter(|s| in_view("unsorted", s)).count(),
        duplicates: samples.iter().filter(|s| in_view("duplicates", s)).count(),
    };
    let mut types: HashMap<&str, usize> = HashMap::new();
    let mut collections: HashMap<i64, usize> = HashMap::new();
    let mut folders: HashMap<&Path, usize> = HashMap::new();
    for sample in &samples {
        if let Some(kind) = sample.sound_type.as_deref() {
            *types.entry(kind).or_default() += 1;
        }
        let mut counted: HashSet<i64> = HashSet::new();
        for id in &sample.collections {
            for &up in holding.get(id).into_iter().flatten() {
                if counted.insert(up) {
                    *collections.entry(up).or_default() += 1;
                }
            }
        }
        for folder in sample.path.ancestors().skip(1) {
            *folders.entry(folder).or_default() += 1;
        }
    }
    let mut types: Vec<(String, usize)> = types
        .into_iter()
        .map(|(kind, count)| (kind.to_string(), count))
        .collect();
    types.sort();
    let mut collections: Vec<(i64, usize)> = collections.into_iter().collect();
    collections.sort();
    let mut folders: Vec<(PathBuf, usize)> = folders
        .into_iter()
        .map(|(folder, count)| (folder.to_path_buf(), count))
        .collect();
    folders.sort();

    Ok(Facets {
        families: family_counts(samples.iter().copied()),
        types,
        extensions: extension_counts(samples.iter().copied()),
        library,
        collections,
        folders,
    })
}

/// A sample and how far its timbre is from the reference's (see
/// `timbre::rank`): 0 is the same sound.
#[derive(Serialize)]
pub struct Neighbour {
    #[serde(flatten)]
    pub sample: SampleInfo,
    pub distance: f32,
}

/// The samples sounding most like a reference, and how many of those the
/// search keeps could not be compared: not measured yet by the background
/// pass, or silent.
#[derive(Serialize)]
pub struct Similar {
    pub samples: Vec<Neighbour>,
    pub unmeasured: usize,
}

/// The references first, whatever the search, then the `count` samples the
/// search keeps (the same as `search`'s) that sound most like all of them,
/// nearest first: with several references, a sample is as far as the one it
/// sounds least like. Each reference's timbre is measured if needed; an
/// error when one has none (silence) or is not in the library. `weights`:
/// what counts more or less in the comparison (see `timbre::Weights`).
pub fn similar(
    db: &Connection,
    references: &[PathBuf],
    filters: Filters,
    count: usize,
    weights: timbre::Weights,
) -> Result<Similar, Box<dyn Error>> {
    // Each reference's distance to every sample measured.
    let mut rankings: Vec<HashMap<PathBuf, f32>> = Vec::new();
    for reference in references {
        let file_id = db::require_file_id(db, reference)?;
        rankings.push(
            crate::similar(db, file_id, reference, weights)?
                .into_iter()
                .collect(),
        );
    }
    let mut kept: HashMap<PathBuf, SampleInfo> = search_in(db, filters)?
        .into_iter()
        .map(|sample| (sample.path.clone(), sample))
        .collect();
    let mut samples = Vec::new();
    for reference in references {
        // Left out by the search, a reference is still shown first.
        let own = match kept.remove(reference) {
            Some(sample) => sample,
            None => search(db, "", false, None)?
                .into_iter()
                .find(|sample| &sample.path == reference)
                .ok_or_else(|| format!("{} is not in the library", reference.display()))?,
        };
        samples.push(Neighbour {
            sample: own,
            distance: 0.0,
        });
    }
    let measured: HashSet<&PathBuf> = rankings
        .first()
        .map(|ranking| ranking.keys().collect())
        .unwrap_or_default();
    let unmeasured = kept.keys().filter(|path| !measured.contains(path)).count();
    let mut nearest: Vec<(f32, PathBuf)> = kept
        .keys()
        .filter_map(|path| {
            let distances = rankings.iter().map(|ranking| ranking.get(path).copied());
            distances
                .collect::<Option<Vec<f32>>>()
                .map(|all| (all.into_iter().fold(0.0, f32::max), path.clone()))
        })
        .collect();
    nearest.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    for (distance, path) in nearest.into_iter().take(count) {
        if let Some(sample) = kept.remove(&path) {
            samples.push(Neighbour { sample, distance });
        }
    }
    Ok(Similar {
        samples,
        unmeasured,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{memory_db, put_in, save_sample};

    fn names(samples: Vec<SampleInfo>) -> Vec<String> {
        samples
            .into_iter()
            .map(|sample| {
                sample
                    .path
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect()
    }

    /// A small library: the tempo, key, loop and type come from the names.
    fn library() -> Connection {
        let db = memory_db();
        save_sample(&db, "/lib/Loops/Djembe 100BPM D#m.wav");
        save_sample(&db, "/lib/Loops/Bass 120BPM Am.wav");
        let kick = save_sample(&db, "/lib/Drums/Kick_01.wav");
        put_in(&db, kick, "dry");
        db
    }

    fn found(text: &str) -> Vec<String> {
        names(search(&library(), text, false, None).unwrap())
    }

    #[test]
    fn counts_for_the_left_column() {
        let db = library();
        let kick =
            db::require_file_id(&db, std::path::Path::new("/lib/Drums/Kick_01.wav")).unwrap();
        db::set_favorite(&db, kick, true).unwrap();
        let counts = counts(&db).unwrap();
        assert_eq!((counts.all, counts.favorites, counts.unsorted), (3, 1, 2));
        // The djembe is percussion, the bass a bass, the kick drums.
        let mut families = counts.families;
        families.sort();
        assert_eq!(
            families,
            [
                ("bass".to_string(), 1),
                ("drums".to_string(), 1),
                ("percussion".to_string(), 1)
            ]
        );
        assert_eq!(counts.extensions, [("wav".to_string(), 3)]);
    }

    #[test]
    fn facets_follow_every_filter() {
        let db = library();
        save_sample(&db, "/lib/Drums/Kick_02.mp3");
        let dry = db::require_file_id(&db, Path::new("/lib/Drums/Kick_02.mp3")).unwrap();
        put_in(&db, dry, "dry");
        put_in(&db, dry, "loud");
        let facets_of = |text| {
            let filters = Filters {
                text,
                ..Filters::default()
            };
            facets(&db, filters, "all").unwrap()
        };
        let pairs = |list: &[(&str, usize)]| -> Vec<(String, usize)> {
            list.iter()
                .map(|(name, n)| (name.to_string(), *n))
                .collect()
        };
        // The collections' counts, by name.
        let named = |facets: &Facets| -> Vec<(String, usize)> {
            let names: HashMap<i64, String> = db::collections(&db)
                .unwrap()
                .into_iter()
                .map(|c| (c.id, c.name))
                .collect();
            let mut named: Vec<(String, usize)> = facets
                .collections
                .iter()
                .map(|(id, n)| (names[id].clone(), *n))
                .collect();
            named.sort();
            named
        };

        // Nothing searched: the whole library.
        let all = facets_of("");
        assert_eq!(all.extensions, pairs(&[("wav", 3), ("mp3", 1)]));
        assert_eq!(named(&all), pairs(&[("dry", 2), ("loud", 1)]));

        // MP3 only: every count among them, the formats' own too.
        let mp3 = facets_of("ext:mp3");
        assert_eq!(mp3.families, pairs(&[("drums", 1)]));
        assert_eq!(named(&mp3), pairs(&[("dry", 1), ("loud", 1)]));
        assert_eq!(mp3.extensions, pairs(&[("mp3", 1)]));

        // The drums: the formats among them, the other families none.
        let drums = facets_of("type:drums");
        assert_eq!(drums.extensions, pairs(&[("mp3", 1), ("wav", 1)]));
        assert_eq!(drums.families, pairs(&[("drums", 2)]));
        // Each subtype on its own, for the type picker.
        assert_eq!(drums.types, pairs(&[("drums/kick", 2)]));
        assert_eq!(
            all.types,
            pairs(&[("bass", 1), ("drums/kick", 2), ("percussion/djembe", 1)])
        );

        // A collection searched: the other filters' counts among its samples.
        let loud = facets_of("#loud");
        assert_eq!(loud.extensions, pairs(&[("mp3", 1)]));
        assert_eq!(named(&loud), pairs(&[("dry", 1), ("loud", 1)]));

        // A view and a word narrow every count.
        let unsorted = facets(&db, Filters::default(), "unsorted").unwrap();
        assert_eq!(unsorted.extensions, pairs(&[("wav", 2)]));
        assert!(unsorted.collections.is_empty());
        assert_eq!(facets_of("djembe").extensions, pairs(&[("wav", 1)]));

        // The views, the collections and the folders among the samples
        // listed too: with a collection open, its samples only.
        let set = db::create_collection(&db, "set", None).unwrap();
        db::add_to_collection(&db, set, &[dry]).unwrap();
        db::set_favorite(&db, dry, true).unwrap();
        let kicks = facets(
            &db,
            Filters {
                text: "kick",
                collection: Some(set),
                ..Filters::default()
            },
            "all",
        )
        .unwrap();
        assert_eq!(
            kicks.library,
            LibraryCounts {
                all: 1,
                favorites: 1,
                unsorted: 0,
                duplicates: 0
            }
        );
        assert_eq!(named(&kicks), pairs(&[("dry", 1), ("loud", 1), ("set", 1)]));
        // A collection holding one that holds the sample counts it, once.
        let dry_id = db::collection_by_name(&db, "dry").unwrap();
        db::move_collection(&db, dry_id, Some(set)).unwrap();
        let all = facets_of("");
        assert_eq!(named(&all), pairs(&[("dry", 2), ("loud", 1), ("set", 2)]));
        let folder = |path: &str| {
            kicks
                .folders
                .iter()
                .find(|(folder, _)| folder == Path::new(path))
                .map(|(_, count)| *count)
        };
        assert_eq!(folder("/lib"), Some(1));
        assert_eq!(folder("/lib/Drums"), Some(1));
        assert_eq!(folder("/lib/Loops"), None);
    }

    #[test]
    fn extension_filter() {
        assert_eq!(parse("ext:WAV").extension.as_deref(), Some("wav"));
        assert_eq!(parse("ext:.mp3").extension.as_deref(), Some("mp3"));
        // Still being typed, or no audio format: filters nothing.
        assert_eq!(parse("ext:").extension, None);
        assert_eq!(parse("ext:wa").extension, None);
        assert_eq!(parse("ext:txt").extension, None);

        let db = library();
        save_sample(&db, "/lib/Loops/Break 90BPM.MP3");
        save_sample(&db, "/lib/Loops/Amen.rx2");
        save_sample(&db, "/lib/Loops/Funk.rx2");
        let found = |text| names(search(&db, text, false, None).unwrap());
        // Whatever the extension's case.
        assert_eq!(found("ext:mp3"), ["Break 90BPM.MP3"]);
        assert_eq!(found("ext:rx2 funk"), ["Funk.rx2"]);
        assert_eq!(found("ext:wav").len(), 3);
        assert!(found("ext:flac").is_empty());
        // Most first, then by name.
        assert_eq!(
            counts(&db).unwrap().extensions,
            [
                ("wav".to_string(), 3),
                ("rx2".to_string(), 2),
                ("mp3".to_string(), 1)
            ]
        );
    }

    #[test]
    fn words_and_collections() {
        let query = parse("kick  #Dry #");
        assert_eq!(query.words, ["kick"]);
        assert_eq!(query.collections, ["Dry"]);
        assert_eq!(found("kick"), ["Kick_01.wav"]);
        assert_eq!(found("#DRY"), ["Kick_01.wav"]);
        // A word is found in a collection's name too ("dry" is in no path),
        // a `#name` only as a whole name.
        assert_eq!(found("dry"), ["Kick_01.wav"]);
        assert!(found("#dr").is_empty());
    }

    #[test]
    fn tempo_ranges() {
        assert_eq!(tempo_range("120"), Some(120..=120));
        assert_eq!(tempo_range("118-124"), Some(118..=124));
        assert_eq!(tempo_range("150-120"), Some(120..=150));
        // Any tempo that can be set by hand, 20 to 400.
        assert_eq!(tempo_range("20"), Some(20..=20));
        assert_eq!(tempo_range("400"), Some(400..=400));
        assert_eq!(tempo_range("401"), None);
        // Still being typed: no filter.
        assert_eq!(tempo_range("1"), None);
        assert_eq!(tempo_range("118-"), None);
        assert_eq!(tempo_range("12-130"), None);
    }

    #[test]
    fn tempo_filter() {
        assert_eq!(parse("BPM:120").tempos, Some(120..=120));
        assert_eq!(found("bpm:95-105"), ["Djembe 100BPM D#m.wav"]);
        // A sample without a tempo is left out.
        assert_eq!(found("bpm:20-400").len(), 2);
        // The next filter, still being typed, keeps the last valid one.
        assert_eq!(parse("bpm:120 bpm:1").tempos, Some(120..=120));
        assert_eq!(found("bpm:1").len(), 3);
    }

    #[test]
    fn within_a_folder_and_those_below_it() {
        let db = library();
        let within = |folder: &str, text: &str| {
            let filters = Filters {
                text,
                folder: Some(Path::new(folder)),
                ..Default::default()
            };
            names(search_in(&db, filters).unwrap())
        };
        assert_eq!(
            within("/lib/Loops", ""),
            ["Bass 120BPM Am.wav", "Djembe 100BPM D#m.wav"]
        );
        assert_eq!(within("/lib", "").len(), 3);
        // The search box applies within it.
        assert_eq!(within("/lib/Loops", "bpm:100"), ["Djembe 100BPM D#m.wav"]);
        assert!(within("/lib/Loops", "kick").is_empty());
        // Whole folder names: "Loop" is not "Loops".
        assert!(within("/lib/Loop", "").is_empty());
        assert!(within("/elsewhere", "").is_empty());
    }

    #[test]
    fn key_filter() {
        assert_eq!(parse("key:bbm").key.as_deref(), Some("A#m"));
        assert_eq!(parse("KEY:Am").key.as_deref(), Some("Am"));
        assert_eq!(parse("key:").key, None);
        assert_eq!(found("key:am"), ["Bass 120BPM Am.wav"]);
        assert_eq!(found("key:Ebm"), ["Djembe 100BPM D#m.wav"]);
        assert_eq!(found("key:8a"), ["Bass 120BPM Am.wav"]);
    }

    #[test]
    fn loop_filter() {
        assert_eq!(parse("dup:yes").duplicate, Some(true));
        assert_eq!(parse("DUP:n").duplicate, Some(false));
        assert_eq!(parse("dup:").duplicate, None);
        assert!(found("dup:yes").is_empty());
        assert_eq!(found("dup:no").len(), 3);
        assert_eq!(parse("loop:yes").looped, Some(true));
        assert_eq!(parse("loop:N").looped, Some(false));
        assert_eq!(parse("loop:ye").looped, None);
        assert_eq!(found("loop:no"), ["Kick_01.wav"]);
        assert_eq!(found("loop:yes").len(), 2);
    }

    #[test]
    fn type_filter() {
        assert_eq!(parse("type:Kick").sound_type.as_deref(), Some("kick"));
        assert_eq!(parse("type:nothing").sound_type, None);
        assert_eq!(found("type:kick"), ["Kick_01.wav"]);
        assert_eq!(found("type:drums"), ["Kick_01.wav"]);
        assert_eq!(found("type:bass"), ["Bass 120BPM Am.wav"]);
    }

    #[test]
    fn filters_combine() {
        assert_eq!(found("loop:yes bpm:120 bass"), ["Bass 120BPM Am.wav"]);
        assert!(found("loop:yes type:kick").is_empty());
        // Nothing typed: the whole library, by path.
        assert_eq!(
            found(""),
            ["Kick_01.wav", "Bass 120BPM Am.wav", "Djembe 100BPM D#m.wav"]
        );
    }
}

#[cfg(test)]
mod edge_case_tests {
    use super::*;
    use crate::test_support::{memory_db, put_in, save_sample};

    /// Text a user might type or paste: none may panic, and each filter
    /// still being typed or mistyped filters nothing.
    const ODD_TEXT: [&str; 24] = [
        "",
        "   \t ",
        "#",
        "# ## ###",
        "#🥁",
        "bpm:",
        "bpm:abc",
        "bpm:-",
        "bpm:120-130-140",
        "bpm:-120",
        "bpm:99999999999999999999",
        "bpm:0",
        "key:",
        "key:H",
        "key:zzz",
        "key:🥁",
        "key:é",
        "\u{212A}ey:Am",
        "type:",
        "type:/",
        "type:drums/",
        "type:/kick",
        "loop:maybe",
        "e\u{301} \u{301} 🥁\u{200d}🔥",
    ];

    #[test]
    fn odd_text_never_panics_nor_filters_by_mistake() {
        for text in ODD_TEXT {
            let query = parse(text);
            assert_eq!(query.tempos, None, "{text:?}");
            assert_eq!(query.key, None, "{text:?}");
            assert_eq!(query.looped, None, "{text:?}");
            assert_eq!(query.sound_type, None, "{text:?}");
        }
    }

    #[test]
    fn lone_hashes_and_blank_text() {
        assert_eq!(parse(""), Query::default());
        assert_eq!(parse(" \t\n "), Query::default());
        assert_eq!(parse("#"), Query::default());
        // `##` names a collection `#`: none is, nothing breaks.
        assert_eq!(parse("##").collections, ["#"]);
        let db = memory_db();
        save_sample(&db, "/lib/#1 kick.wav");
        assert!(search(&db, "##", false, None).unwrap().is_empty());
        assert_eq!(search(&db, "#", false, None).unwrap().len(), 1);
        assert_eq!(search(&db, "   ", false, None).unwrap().len(), 1);
    }

    #[test]
    fn a_mistyped_filter_is_not_searched_as_a_word() {
        let db = memory_db();
        save_sample(&db, "/lib/Kick_01.wav");
        for text in [
            "bpm:abc",
            "key:zzz",
            "type:nothing",
            "loop:maybe",
            "bpm:5000",
        ] {
            assert_eq!(search(&db, text, false, None).unwrap().len(), 1, "{text}");
        }
    }

    #[test]
    fn reversed_and_equal_tempo_ranges() {
        assert_eq!(parse("bpm:130-120").tempos, Some(120..=130));
        assert_eq!(parse("bpm:120-120").tempos, Some(120..=120));
        assert_eq!(parse("bpm:400-20").tempos, Some(20..=400));
        assert_eq!(parse("bpm:401-20").tempos, None);
        assert_eq!(parse("bpm:+120").tempos, Some(120..=120));
    }

    #[test]
    fn filters_are_read_in_any_case_and_the_last_valid_one_wins() {
        let query = parse("TYPE:Kick LOOP:Yes Key:bbm BpM:90 type:drums key:x loop:?");
        assert_eq!(query.sound_type.as_deref(), Some("drums"));
        assert_eq!(query.looped, Some(true));
        assert_eq!(query.key.as_deref(), Some("A#m"));
        assert_eq!(query.tempos, Some(90..=90));
        assert!(query.words.is_empty() && query.collections.is_empty());
    }

    #[test]
    fn words_and_names_keep_their_characters() {
        let query = parse("100% a_b #Été 🥁 \"loud\" bpm:120x");
        assert_eq!(query.words, ["100%", "a_b", "🥁", "\"loud\""]);
        assert_eq!(query.collections, ["Été"]);
        assert_eq!(query.tempos, None);
    }

    #[test]
    fn unicode_words_and_names_through_the_whole_search() {
        let db = memory_db();
        let kick = save_sample(&db, "/lib/Été/鼓 kick 🥁.wav");
        save_sample(&db, "/lib/100% wet.wav");
        put_in(&db, kick, "Straße");
        let count = |text: &str| search(&db, text, false, None).unwrap().len();
        assert_eq!(count("ÉTÉ"), 1);
        assert_eq!(count("鼓"), 1);
        assert_eq!(count("🥁"), 1);
        assert_eq!(count("#STRASSE"), 0);
        assert_eq!(count("#STRAßE"), 1);
        assert_eq!(count("straß"), 1);
        assert_eq!(count("%"), 1);
        assert_eq!(count("_"), 0);
    }

    #[test]
    fn keeps_without_any_filter_keeps_everything() {
        let db = memory_db();
        save_sample(&db, "/lib/nothing known.wav");
        let sample = db::search(&db, &[], &[], false, None).unwrap().remove(0);
        assert!(Query::default().keeps(&sample));
        assert!(!parse("bpm:120").keeps(&sample));
        assert!(!parse("key:Am").keeps(&sample));
        assert!(!parse("type:drums").keeps(&sample));
    }
}
