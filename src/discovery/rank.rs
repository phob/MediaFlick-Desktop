use std::cmp::Ordering;

use super::DiscoveryTitle;
use super::ask::AskTitle;

const PRIOR_MEAN: f64 = 6.5;
const PRIOR_VOTES: f64 = 120.0;

pub fn weighted_rating(title: &DiscoveryTitle) -> Option<f64> {
    let average = title
        .vote_average
        .filter(|value| value.is_finite() && *value > 0.0)?;
    match title.vote_count {
        Some(votes) if votes >= 0 => {
            let v = votes as f64;
            Some((v * average + PRIOR_VOTES * PRIOR_MEAN) / (v + PRIOR_VOTES))
        }
        _ => Some(average),
    }
}

pub fn compare_weighted_rating(left: &DiscoveryTitle, right: &DiscoveryTitle) -> Ordering {
    match (weighted_rating(left), weighted_rating(right)) {
        (Some(left), Some(right)) => right.total_cmp(&left),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

pub fn sort_by_rating(titles: &mut [AskTitle]) {
    titles.sort_by(|left, right| compare_weighted_rating(&left.title, &right.title));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::discovery::test_support::movie;

    #[test]
    fn weighted_rating_keeps_well_voted_classics_ahead_of_one_vote_tens() {
        let mut blade_runner = movie(78, "Blade Runner", 1982);
        blade_runner.vote_average = Some(7.9);
        blade_runner.vote_count = Some(14_000);

        let mut obscure = movie(999, "One Vote Film", 1988);
        obscure.vote_average = Some(10.0);
        obscure.vote_count = Some(1);

        assert_eq!(
            compare_weighted_rating(&blade_runner, &obscure),
            Ordering::Less
        );
    }

    #[test]
    fn missing_vote_count_falls_back_to_raw_vote_average() {
        let mut high = movie(1, "High", 1985);
        high.vote_average = Some(8.2);
        let mut low = movie(2, "Low", 1985);
        low.vote_average = Some(6.1);

        assert_eq!(compare_weighted_rating(&high, &low), Ordering::Less);
    }
}
