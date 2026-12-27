use serde::Deserialize;

use super::TitleMedia;
use super::brief::{BriefMedia, DiscoveryBrief};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamPick {
    pub title: String,
    pub original_title: String,
    pub year: i64,
    pub media_type: TitleMedia,
    pub fit: u8,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StreamItem {
    Brief(DiscoveryBrief),
    Pick(StreamPick),
    DropIndex(usize),
    SelectIndex {
        index: usize,
        fit: u8,
        reason: String,
    },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum RawLine {
    Brief {
        #[serde(default)]
        name: String,
        #[serde(default, rename = "yearFrom")]
        year_from: Option<i64>,
        #[serde(default, rename = "yearTo")]
        year_to: Option<i64>,
        #[serde(default)]
        media: BriefMedia,
        #[serde(default)]
        flavor: String,
    },
    Pick {
        title: String,
        #[serde(default, rename = "originalTitle")]
        original_title: String,
        year: i64,
        #[serde(rename = "mediaType")]
        media_type: TitleMedia,
        #[serde(default = "default_fit")]
        fit: u8,
        #[serde(default)]
        reason: String,
    },
    Drop {
        index: usize,
    },
    Select {
        index: usize,
        #[serde(default = "default_fit")]
        fit: u8,
        #[serde(default)]
        reason: String,
    },
}

fn default_fit() -> u8 {
    4
}

#[derive(Default)]
pub struct LineParser {
    buffer: String,
}

impl LineParser {
    pub fn push(&mut self, chunk: &str) -> Vec<StreamItem> {
        self.buffer.push_str(chunk);
        let mut items = Vec::new();
        while let Some(newline) = self.buffer.find('\n') {
            let line = self.buffer[..newline].to_string();
            self.buffer.drain(..=newline);
            if let Some(item) = parse_line(&line) {
                items.push(item);
            }
        }
        items
    }

    pub fn finish(&mut self) -> Vec<StreamItem> {
        let tail = std::mem::take(&mut self.buffer);
        parse_line(&tail).into_iter().collect()
    }
}

pub fn parse_line(raw: &str) -> Option<StreamItem> {
    let trimmed = raw.trim();
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end < start {
        return None;
    }
    let slice = &trimmed[start..=end];
    let parsed = serde_json::from_str::<RawLine>(slice).ok()?;
    match parsed {
        RawLine::Brief {
            name,
            year_from,
            year_to,
            media,
            flavor,
        } => Some(StreamItem::Brief(DiscoveryBrief {
            name,
            year_from,
            year_to,
            media,
            flavor,
        })),
        RawLine::Pick {
            title,
            original_title,
            year,
            media_type,
            fit,
            reason,
        } => {
            let title = clean_text(&title, 200);
            if title.is_empty() || !(1880..=2100).contains(&year) {
                return None;
            }
            let original_title = clean_text(&original_title, 200);
            let original_title = if original_title.is_empty() {
                title.clone()
            } else {
                original_title
            };
            Some(StreamItem::Pick(StreamPick {
                title,
                original_title,
                year,
                media_type,
                fit: fit.clamp(1, 5),
                reason: clean_text(&reason, 240),
            }))
        }
        RawLine::Drop { index } => Some(StreamItem::DropIndex(index)),
        RawLine::Select { index, fit, reason } => Some(StreamItem::SelectIndex {
            index,
            fit: fit.clamp(1, 5),
            reason: clean_text(&reason, 240),
        }),
    }
}

fn clean_text(raw: &str, max_chars: usize) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max_chars)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_parser_handles_split_chunks_markdown_fences_and_bad_lines() {
        let mut parser = LineParser::default();
        let first =
            parser.push("```jsonl\n{\"kind\":\"brief\",\"name\":\"Cozy sci-fi\",\"yearFrom\":1980");
        assert!(first.is_empty());

        let second = parser.push(",\"yearTo\":1999,\"media\":\"movie\",\"flavor\":\"warm\"}\nnot json\n{\"kind\":\"pick\",\"title\":\"Cocoon\",\"originalTitle\":\"Cocoon\",\"year\":1985,\"mediaType\":\"movie\",\"fit\":5,\"reason\":\"Warm wonder.\"}\n");
        assert_eq!(second.len(), 2);
        assert!(matches!(second[0], StreamItem::Brief(_)));
        assert!(
            matches!(second[1], StreamItem::Pick(ref pick) if pick.title == "Cocoon" && pick.fit == 5)
        );

        let third = parser.push("{\"kind\":\"drop\",\"index\":3}");
        assert!(third.is_empty());
        let tail = parser.finish();
        assert_eq!(tail, vec![StreamItem::DropIndex(3)]);
    }
}
