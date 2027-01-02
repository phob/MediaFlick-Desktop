use serde::Serialize;

use super::updater::version_order;

const HEADING: &str = "### Highlights";
const MAX_HIGHLIGHTS: usize = 7;
const MAX_TITLE_CHARS: usize = 60;
const MAX_TEXT_CHARS: usize = 240;
const MAX_RELEASES: usize = 10;
const CHANGELOG: &str = include_str!("../../CHANGELOG.md");

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
pub struct Highlight {
    pub title: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
pub struct ReleaseHighlights {
    pub version: String,
    pub highlights: Vec<Highlight>,
}

pub fn parse(notes: &str) -> Vec<Highlight> {
    notes
        .lines()
        .skip_while(|line| line.trim_end() != HEADING)
        .skip(1)
        .take_while(|line| !is_heading(line))
        .filter_map(highlight)
        .take(MAX_HIGHLIGHTS)
        .collect()
}

pub fn newest_first(
    releases: impl IntoIterator<Item = (String, Vec<Highlight>)>,
) -> Vec<ReleaseHighlights> {
    let mut releases = releases
        .into_iter()
        .filter(|(_, highlights)| !highlights.is_empty())
        .map(|(version, highlights)| ReleaseHighlights {
            version,
            highlights,
        })
        .collect::<Vec<_>>();
    releases.sort_by(|left, right| version_order(&right.version, &left.version));
    releases.dedup_by(|left, right| left.version == right.version);
    releases.truncate(MAX_RELEASES);
    releases
}

pub fn installed_since(seen: Option<&str>) -> Vec<ReleaseHighlights> {
    in_changelog(CHANGELOG, seen, env!("CARGO_PKG_VERSION"))
}

fn in_changelog(changelog: &str, seen: Option<&str>, current: &str) -> Vec<ReleaseHighlights> {
    newest_first(
        changelog
            .split("\n## [")
            .skip(1)
            .filter_map(|section| section.split_once(']'))
            .filter(|(version, _)| {
                version.starts_with(|first: char| first.is_ascii_digit())
                    && version_order(version, current).is_le()
                    && seen.is_none_or(|seen| version_order(version, seen).is_gt())
            })
            .map(|(version, notes)| (version.to_string(), parse(notes))),
    )
}

fn is_heading(line: &str) -> bool {
    let text = line.trim_start_matches('#');
    text.len() < line.len() && (text.is_empty() || text.starts_with(' '))
}

fn highlight(line: &str) -> Option<Highlight> {
    let (title, text) = line
        .trim_end()
        .strip_prefix("- **")?
        .split_once(".** ")
        .map(|(title, text)| (title.trim(), text.trim()))?;
    (is_plain(title, MAX_TITLE_CHARS) && is_plain(text, MAX_TEXT_CHARS)).then(|| Highlight {
        title: title.to_string(),
        text: text.to_string(),
    })
}

fn is_plain(text: &str, max_chars: usize) -> bool {
    !text.is_empty()
        && text.chars().count() <= max_chars
        && !text
            .chars()
            .any(|ch| ch.is_control() || matches!(ch, '*' | '`' | '<' | '>' | '[' | ']'))
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::{ReleaseHighlights, in_changelog, parse};

    #[derive(Deserialize)]
    struct Case {
        name: String,
        notes: String,
        shown: Vec<(String, String)>,
    }

    #[test]
    fn reads_the_notes_the_release_check_was_agreed_on() {
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../fixtures/release-notes/highlights.json"))
                .unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let shown = parse(&case.notes)
                .into_iter()
                .map(|highlight| (highlight.title, highlight.text))
                .collect::<Vec<_>>();
            assert_eq!(shown, case.shown, "{}", case.name);
        }
    }

    const CHANGELOG: &str = "# Changelog\n\n## [Unreleased]\n\n### Highlights\n\n- **Later.** Not out yet.\n\n\
        ## [0.3.1] - 2027-01-02\n\n### Highlights\n\n<!-- no highlights -->\n\n### Fixed\n\n- A fix.\n\n\
        ## [0.3.0] - 2027-01-01\n\n### Highlights\n\n- **Big.** The big one.\n\n### Added\n\n- More.\n\n\
        ## [0.2.3] - 2026-12-30\n\n### Highlights\n\n- **Small.** The small one.\n\n\
        ## [0.2.2] - 2026-11-29\n\nLong notes.\n\n### Added\n\n- **Living Library.** Not a highlight.\n";

    fn versions(seen: Option<&str>, current: &str) -> Vec<String> {
        in_changelog(CHANGELOG, seen, current)
            .into_iter()
            .map(|ReleaseHighlights { version, .. }| version)
            .collect()
    }

    #[test]
    fn shows_every_release_since_the_last_one_seen_up_to_the_installed_one() {
        assert_eq!(versions(None, "0.3.1"), ["0.3.0", "0.2.3"]);
        assert_eq!(versions(None, "0.2.3"), ["0.2.3"]);
        assert_eq!(versions(None, "0.2.2"), Vec::<String>::new());
        assert_eq!(versions(Some("0.2.3"), "0.3.1"), ["0.3.0"]);
        assert_eq!(versions(Some("0.3.0"), "0.3.1"), Vec::<String>::new());
        assert_eq!(versions(Some("0.4.0"), "0.3.1"), Vec::<String>::new());
    }

    #[test]
    fn dev_builds_show_prior_released_highlights_only_when_unseen() {
        assert_eq!(versions(None, "0.3.0-dev"), ["0.2.3"]);
        assert_eq!(versions(Some("0.2.2"), "0.3.0-dev"), ["0.2.3"]);
        assert_eq!(versions(Some("0.2.3"), "0.3.0-dev"), Vec::<String>::new());
    }
}
