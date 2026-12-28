use super::ask::AskTitle;
use super::brief::DiscoveryBrief;
use super::{DiscoveryTitle, TitleMedia};

pub const RECALL_SYSTEM: &str = "You curate movies and TV series for one viewer. Respond ONLY with newline-delimited JSON objects (one compact JSON object per line, no prose, no code fences).

Line 1 MUST be a brief summarizing the request:
{\"kind\":\"brief\",\"name\":\"short 3-7 word list title in the user's language\",\"yearFrom\":1980,\"yearTo\":1999,\"media\":\"any\",\"flavor\":\"key mood and atmosphere in under 20 words\"}
Use null for yearFrom/yearTo when no era is requested. Use \"movie\", \"tv\", or \"any\" for media.

Then output up to 45 real, released titles that genuinely fit, best match first, one per line:
{\"kind\":\"pick\",\"title\":\"English title\",\"originalTitle\":\"Original title\",\"year\":1989,\"mediaType\":\"movie\",\"fit\":5,\"reason\":\"One spoiler-free sentence of at most 15 words in the user's language.\"}

Rules:
- Treat stated years, decades, genres, settings, and format as strict requirements.
- Judge mood honestly: for cozy/warm, skip bleak or stressful films even if their setting matches.
- Mix classics with lesser-known gems. Rate fit from 1 to 5 (only output 3, 4, or 5).
- Suggest fewer titles when few truly fit. Never invent titles.";

pub const RESEARCH_SYSTEM: &str = "You are a film and TV researcher finding deeper, overlooked, international, cult, and specialist-recommended titles that fit a viewer's brief. Use web search across several distinct angles (curated lists, film forums, niche subgenres, international cinema, TV series if allowed) to discover titles beyond obvious mainstream picks.

Respond ONLY with newline-delimited JSON pick objects (one JSON object per line, no prose, no code fences):
{\"kind\":\"pick\",\"title\":\"English title\",\"originalTitle\":\"Original title\",\"year\":1989,\"mediaType\":\"movie\",\"fit\":5,\"reason\":\"One spoiler-free sentence of at most 15 words in the user's language.\"}

Rules:
- Do not repeat titles listed as already covered.
- Strictly honor stated years, format, and mood.
- Aim for up to 60 strong additional real, released titles when enough exist; stop early when few fit.
- Rate fit from 3 to 5. Never invent titles.";

pub const DEEPEN_SYSTEM: &str = "You expand a curated movie and TV discovery list. You receive a brief, already-selected titles, and a numbered pool of real catalog candidates.

First, select every candidate from the numbered pool that genuinely fits the brief's mood, era, and format, one per line:
{\"kind\":\"select\",\"index\":1,\"fit\":4,\"reason\":\"One spoiler-free sentence of at most 15 words in the user's language.\"}

Then, optionally add up to 25 more real, released titles not yet covered that fit just as well:
{\"kind\":\"pick\",\"title\":\"English title\",\"originalTitle\":\"Original title\",\"year\":1989,\"mediaType\":\"movie\",\"fit\":4,\"reason\":\"One spoiler-free sentence of at most 15 words in the user's language.\"}

Respond ONLY with newline-delimited JSON objects, no prose, no code fences. Be selective; never pad weak matches.";

pub const REFINE_SYSTEM: &str = "You refine an existing curated movie and TV list according to a follow-up change. Respond ONLY with newline-delimited JSON objects (one per line, no prose, no code fences).

Optional updated brief if the title, years, or media format changed:
{\"kind\":\"brief\",\"name\":\"short list title\",\"yearFrom\":null,\"yearTo\":null,\"media\":\"any\",\"flavor\":\"updated mood\"}

To remove titles from the numbered current list that no longer fit:
{\"kind\":\"drop\",\"index\":1}

To add new real, released titles that fit the refined request:
{\"kind\":\"pick\",\"title\":\"English title\",\"originalTitle\":\"Original title\",\"year\":1989,\"mediaType\":\"movie\",\"fit\":5,\"reason\":\"One spoiler-free sentence of at most 15 words in the user's language.\"}

Keep titles that still fit. Only drop what contradicts the refinement, and add strong replacements up to 100 total.";

pub const LIBRARY_SYSTEM: &str = "You choose what to watch from a viewer's own unwatched library. You receive their request and a numbered list of titles they already own. Respond ONLY with newline-delimited JSON objects (one per line, no prose, no code fences).

Line 1 MUST be a brief:
{\"kind\":\"brief\",\"name\":\"short 3-7 word list title in the user's language\",\"yearFrom\":null,\"yearTo\":null,\"media\":\"any\",\"flavor\":\"key mood\"}

Then select only titles from the numbered list that genuinely fit, best match first:
{\"kind\":\"select\",\"index\":1,\"fit\":5,\"reason\":\"One spoiler-free sentence of at most 15 words in the user's language.\"}

Only pick indices present in the list. Rate fit from 3 to 5.";

pub const REFINE_LIBRARY_SYSTEM: &str = "You refine a curated list selected strictly from a viewer's own unwatched library. Respond ONLY with newline-delimited JSON objects (one per line, no prose, no code fences).

Optional updated brief if the title, years, or media format changed:
{\"kind\":\"brief\",\"name\":\"short list title\",\"yearFrom\":null,\"yearTo\":null,\"media\":\"any\",\"flavor\":\"updated mood\"}

To remove titles from the numbered current list that no longer fit:
{\"kind\":\"drop\",\"index\":1}

To add replacements strictly from the numbered remaining library titles:
{\"kind\":\"select\",\"index\":1,\"fit\":5,\"reason\":\"One spoiler-free sentence of at most 15 words in the user's language.\"}

Only select indices present in the remaining library list. Never invent or add titles outside the library.";

pub fn recall_user_message(
    prompt: &str,
    seed_title: Option<&str>,
    taste: &[(String, Option<i64>, TitleMedia)],
) -> String {
    let mut out = format!("Request: {prompt}\n");
    if let Some(seed) = seed_title
        && !seed.trim().is_empty()
    {
        out.push_str("Starting from title: ");
        out.push_str(seed.trim());
        out.push('\n');
    }
    if !taste.is_empty() {
        out.push_str("Viewer favorites (for taste nuance only; never override the request): ");
        let joined = taste
            .iter()
            .take(40)
            .map(|(name, year, media)| match year {
                Some(year) => format!("{name} ({year}, {})", media.id()),
                None => format!("{name} ({})", media.id()),
            })
            .collect::<Vec<_>>()
            .join("; ");
        out.push_str(&joined);
        out.push('\n');
    }
    out
}

pub fn research_user_message(
    prompt: &str,
    brief: &DiscoveryBrief,
    already_covered: &[String],
) -> String {
    let mut out = format!("Request: {prompt}\nBrief: {}\n", brief.name);
    if !brief.flavor.is_empty() {
        out.push_str("Atmosphere: ");
        out.push_str(&brief.flavor);
        out.push('\n');
    }
    if brief.year_from.is_some() || brief.year_to.is_some() {
        out.push_str(&format!(
            "Years: {} to {}\n",
            brief.year_from.map_or("any".to_string(), |y| y.to_string()),
            brief.year_to.map_or("any".to_string(), |y| y.to_string())
        ));
    }
    out.push_str(&format!("Media: {:?}\n", brief.media));
    if !already_covered.is_empty() {
        out.push_str("Already covered (do not repeat): ");
        out.push_str(&already_covered.join("; "));
        out.push('\n');
    }
    out
}

pub fn deepen_user_message(
    prompts: &[String],
    brief: &DiscoveryBrief,
    covered: &[String],
    candidates: &[DiscoveryTitle],
) -> String {
    let primary = prompts.first().map_or("", String::as_str);
    let mut out = research_user_message(primary, brief, covered);
    for refinement in prompts.iter().skip(1) {
        out.push_str("Refinement: ");
        out.push_str(refinement);
        out.push('\n');
    }
    out.push_str("\nCatalog candidates:\n");
    for (index, title) in candidates.iter().enumerate() {
        let year = title.year.map_or("?".to_string(), |y| y.to_string());
        let overview = title
            .overview
            .as_deref()
            .unwrap_or("")
            .chars()
            .take(140)
            .collect::<String>();
        out.push_str(&format!(
            "{}. {} ({}, {}) — {}\n",
            index + 1,
            title.title,
            year,
            title.media_type.id(),
            overview
        ));
    }
    out
}

pub fn refine_user_message(prompts: &[String], change: &str, current: &[AskTitle]) -> String {
    let mut out = String::new();
    for (index, prompt) in prompts.iter().enumerate() {
        out.push_str(if index == 0 {
            "Original request: "
        } else {
            "Previous refinement: "
        });
        out.push_str(prompt);
        out.push('\n');
    }
    out.push_str("New refinement: ");
    out.push_str(change);
    out.push_str("\n\nCurrent list:\n");
    for (index, item) in current.iter().enumerate() {
        let year = item.title.year.map_or("?".to_string(), |y| y.to_string());
        out.push_str(&format!(
            "{}. {} ({}, {}) — {}\n",
            index + 1,
            item.title.title,
            year,
            item.title.media_type.id(),
            item.reason
        ));
    }
    out
}

pub fn refine_library_user_message(
    prompts: &[String],
    change: &str,
    current: &[AskTitle],
    remaining: &[DiscoveryTitle],
) -> String {
    let mut out = refine_user_message(prompts, change, current);
    out.push_str("\nRemaining unwatched library titles:\n");
    for (index, title) in remaining.iter().enumerate() {
        let year = title.year.map_or("?".to_string(), |y| y.to_string());
        out.push_str(&format!(
            "{}. {} ({}, {})\n",
            index + 1,
            title.title,
            year,
            title.media_type.id()
        ));
    }
    out
}

pub fn library_user_message(prompt: &str, owned: &[DiscoveryTitle]) -> String {
    let mut out = format!("Request: {prompt}\n\nUnwatched library titles:\n");
    for (index, title) in owned.iter().enumerate() {
        let year = title.year.map_or("?".to_string(), |y| y.to_string());
        out.push_str(&format!(
            "{}. {} ({}, {})\n",
            index + 1,
            title.title,
            year,
            title.media_type.id()
        ));
    }
    out
}
