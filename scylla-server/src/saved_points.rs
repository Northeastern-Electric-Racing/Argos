//! A saved graph's points: how a stretch of them is packed, in the database and on the wire alike, and how a view of
//! them is thinned to what a plot can show. Every number unpacks to exactly the one packed.

/// A line's points in time order: when each was sampled (epoch ms) and its value
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Points {
    pub times: Vec<f64>,
    pub values: Vec<f64>,
}

/// The part of a line a plot is about to show
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct View {
    pub from_ms: f64,
    pub to_ms: f64,
    /// How many pixel columns the plot draws it over
    pub columns: u32,
}

/// A view of a line: the points worth drawing, and how many are saved there
#[derive(Debug, PartialEq)]
pub struct Seen {
    pub points: Points,
    /// Equal to the number of `points` when every saved point is among them
    pub saved: usize,
}

/// The most points a pixel column needs: its first, lowest, highest and last
const POINTS_PER_COLUMN: usize = 4;

/// Marks a column of numbers stored as they are, 8 bytes each
const RAW: u8 = u8::MAX;

/// The powers of ten that are exact in an f64 and that a column's decimals may need
const POWERS_OF_TEN: [f64; 19] = [
    1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16,
    1e17, 1e18,
];

/// Keeps a packed difference, twice as large and then doubled for its sign, exact in the browser's f64 arithmetic
const MAX_SCALED: f64 = (1_i64 << 51) as f64;

impl Points {
    #[must_use]
    pub fn len(&self) -> usize {
        self.times.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.times.is_empty()
    }

    pub fn push(&mut self, time: f64, value: f64) {
        self.times.push(time);
        self.values.push(value);
    }

    /// Whether every point is at or after the one before it
    #[must_use]
    pub fn is_in_time_order(&self) -> bool {
        self.times.is_sorted()
    }
}

/// Packs points as their count (u32, little endian), then the times and the values, each a packed column: a byte `d`,
/// then either each number as `n * 10^d`, a whole number, in zigzag LEB128 differences from the one before (telemetry
/// is decimals a few digits long, so most take 1 to 3 bytes), or, with `d` = `RAW`, each as a little endian f64
#[must_use]
pub fn pack(times: &[f64], values: &[f64]) -> Vec<u8> {
    let mut out = Vec::with_capacity(6 + times.len() * 5);
    out.extend_from_slice(&(times.len() as u32).to_le_bytes());
    pack_column(times, &mut out);
    pack_column(values, &mut out);
    out
}

/// Unpacks what `pack` packed onto the end of `points`; None if it isn't that
pub fn unpack(packed: &[u8], points: &mut Points) -> Option<()> {
    let (count, rest) = packed.split_first_chunk::<4>()?;
    let count = u32::from_le_bytes(*count) as usize;
    let rest = unpack_column(rest, count, &mut points.times)?;
    let rest = unpack_column(rest, count, &mut points.values)?;
    rest.is_empty().then_some(())
}

fn pack_column(numbers: &[f64], out: &mut Vec<u8>) {
    let Some((decimals, scaled)) = as_decimals(numbers) else {
        out.push(RAW);
        out.extend(numbers.iter().flat_map(|n| n.to_le_bytes()));
        return;
    };
    out.push(decimals as u8);
    let mut previous = 0;
    for n in scaled {
        let difference = n - previous;
        previous = n;
        let mut zigzag = ((difference << 1) ^ (difference >> 63)).cast_unsigned();
        while zigzag >= 0x80 {
            out.push(zigzag as u8 | 0x80);
            zigzag >>= 7;
        }
        out.push(zigzag as u8);
    }
}

fn unpack_column<'a>(packed: &'a [u8], count: usize, out: &mut Vec<f64>) -> Option<&'a [u8]> {
    let (&decimals, mut rest) = packed.split_first()?;
    out.reserve(count);
    if decimals == RAW {
        let (raw, rest) = rest.split_at_checked(count * 8)?;
        out.extend(
            raw.as_chunks::<8>()
                .0
                .iter()
                .map(|n| f64::from_le_bytes(*n)),
        );
        return Some(rest);
    }
    let power = *POWERS_OF_TEN.get(usize::from(decimals))?;
    let mut scaled = 0_i64;
    for _ in 0..count {
        let mut zigzag = 0_u64;
        let mut shift = 0;
        loop {
            let (&byte, after) = rest.split_first()?;
            rest = after;
            zigzag |= u64::from(byte & 0x7f).checked_shl(shift)?;
            shift += 7;
            if byte & 0x80 == 0 {
                break;
            }
        }
        scaled = scaled.wrapping_add((zigzag >> 1).cast_signed() ^ -(zigzag & 1).cast_signed());
        out.push(scaled as f64 / power);
    }
    Some(rest)
}

/// The numbers as whole numbers of one power of ten, with how many decimals that is, if each divides back to exactly
/// the same f64. A decimal's nearest f64 is what dividing by an exact power of ten rounds to, so any short decimal does
fn as_decimals(numbers: &[f64]) -> Option<(usize, Vec<i64>)> {
    let mut decimals = 0;
    for &number in numbers {
        while scale(number, *POWERS_OF_TEN.get(decimals)?).is_none() {
            decimals += 1;
        }
    }
    // a number that took fewer decimals than another may not fit with that many
    let scaled = numbers
        .iter()
        .map(|&number| scale(number, POWERS_OF_TEN[decimals]))
        .collect::<Option<_>>()?;
    Some((decimals, scaled))
}

fn scale(number: f64, power: f64) -> Option<i64> {
    let scaled = (number * power).round();
    // also false for NaN
    if scaled.abs() <= MAX_SCALED {
        let scaled = scaled as i64;
        return ((scaled as f64 / power).to_bits() == number.to_bits()).then_some(scaled);
    }
    None
}

/// The points of a line to draw for `view`: all of them where a plot can show that many, else thinned to its columns.
/// The point either side of the view comes along, so the line runs on to the plot's edges
#[must_use]
pub fn see(points: &Points, view: View) -> Seen {
    let Points { times, values } = points;
    let start = times
        .partition_point(|&t| t < view.from_ms)
        .saturating_sub(1);
    let end = (times.partition_point(|&t| t <= view.to_ms) + 1).min(times.len());
    let (times, values) = (&times[start..end], &values[start..end]);
    let points = if times.len() <= POINTS_PER_COLUMN * view.columns as usize {
        Points {
            times: times.to_vec(),
            values: values.to_vec(),
        }
    } else {
        thin(times, values, view)
    };
    Seen {
        points,
        saved: times.len(),
    }
}

/// The first, lowest, highest and last point in each of the view's columns, in time order (M4, as the client's
/// `thinToColumns`): drawn as a line, they cover the same pixels as all of them
fn thin(times: &[f64], values: &[f64], view: View) -> Points {
    let scale = f64::from(view.columns) / (view.to_ms - view.from_ms);
    let column_of = |i: usize| ((times[i] - view.from_ms) * scale).floor() as i64;
    let mut out = Points::default();
    let mut start = 0;
    while start < times.len() {
        let column = column_of(start);
        let (mut lowest, mut highest) = (start, start);
        let mut end = start + 1;
        while end < times.len() && column_of(end) == column {
            if values[end] < values[lowest] {
                lowest = end;
            }
            if values[end] > values[highest] {
                highest = end;
            }
            end += 1;
        }
        let mut kept = [start, lowest.min(highest), lowest.max(highest), end - 1].to_vec();
        kept.dedup();
        for i in kept {
            out.push(times[i], values[i]);
        }
        start = end;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const START_MS: f64 = 1_766_000_000_000.0;

    fn repacked(times: &[f64], values: &[f64]) -> Points {
        let mut points = Points::default();
        unpack(&pack(times, values), &mut points).expect("unpacks what it packed");
        points
    }

    fn bits(numbers: &[f64]) -> Vec<u64> {
        numbers.iter().map(|n| n.to_bits()).collect()
    }

    /// Checks that numbers come back bit for bit, as values and as times
    fn assert_exact(numbers: &[f64]) {
        let points = repacked(numbers, numbers);
        assert_eq!(bits(&points.times), bits(numbers));
        assert_eq!(bits(&points.values), bits(numbers));
    }

    /// Repeatable noise in 0..1
    fn noise(i: u64) -> f64 {
        let mut x = i.wrapping_add(0x9e37_79b9_7f4a_7c15);
        x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (x ^ (x >> 31)) as f64 / u64::MAX as f64
    }

    /// 100 Hz telemetry with a little clock jitter, to two decimals
    fn telemetry(count: u64) -> Points {
        let mut points = Points::default();
        for i in 0..count {
            points.push(
                START_MS + (i * 10) as f64 + (noise(i) * 3.0).floor(),
                (noise(i + count) * 40_000.0).round() / 100.0,
            );
        }
        points
    }

    #[test]
    fn every_number_unpacks_to_exactly_the_one_packed() {
        assert_exact(&[]);
        assert_exact(&[0.0]);
        assert_exact(&[START_MS, START_MS + 10.0, START_MS + 19.5]);
        assert_exact(&[12.34, -0.1, 0.3, 400.0, 1e-7]);
        // f32 telemetry as the client reads it, to its last digit
        assert_exact(&[0.034_567_893, 123_456.79, -9.806_65]);
    }

    #[test]
    fn numbers_that_are_no_short_decimal_are_kept_as_they_are() {
        assert_exact(&[-0.0, 0.1 + 0.2, f64::MIN_POSITIVE, f64::MAX, 1.0 / 3.0]);
        assert_exact(&[1e300, 0.01]);
        assert_exact(&[f64::INFINITY, f64::NEG_INFINITY, 1.0]);
    }

    #[test]
    fn any_f32_telemetry_survives_as_the_client_reads_it() {
        let read_from_json: Vec<f64> = (0..20_000)
            .map(|i| ((noise(i) - 0.5) * 10_f64.powi((i % 12) as i32 - 5)) as f32)
            .map(|value| value.to_string().parse().unwrap())
            .collect();
        for block in read_from_json.chunks(500) {
            assert_exact(block);
        }
    }

    #[test]
    fn telemetry_packs_to_a_few_bytes_a_point() {
        let points = telemetry(4_096);
        let packed = pack(&points.times, &points.values);

        assert_eq!(repacked(&points.times, &points.values), points);
        // against 16 bytes as two f64s, and about 21 as JSON
        assert!(packed.len() < 4_096 * 5, "{} bytes", packed.len());
    }

    #[test]
    fn unpacking_adds_to_the_points_already_there() {
        let mut points = Points::default();
        unpack(&pack(&[1.0], &[10.0]), &mut points).unwrap();
        unpack(&pack(&[2.0], &[20.5]), &mut points).unwrap();
        assert_eq!(points.times, [1.0, 2.0]);
        assert_eq!(points.values, [10.0, 20.5]);
    }

    #[test]
    fn a_damaged_pack_is_refused_not_misread() {
        let packed = pack(&[1.0, 2.0], &[10.0, 20.5]);
        for cut in 0..packed.len() {
            assert_eq!(unpack(&packed[..cut], &mut Points::default()), None);
        }
        let longer = [packed.as_slice(), &[0]].concat();
        assert_eq!(unpack(&longer, &mut Points::default()), None);
        assert_eq!(
            unpack(&[1, 0, 0, 0, 99, 0, 0, 0], &mut Points::default()),
            None
        );
        // a number longer than any packed one
        assert_eq!(
            unpack(
                &[&[1, 0, 0, 0, 0], [0xff; 12].as_slice()].concat(),
                &mut Points::default()
            ),
            None
        );
    }

    fn points(times: &[f64], values: &[f64]) -> Points {
        Points {
            times: times.to_vec(),
            values: values.to_vec(),
        }
    }

    fn view(from_ms: f64, to_ms: f64, columns: u32) -> View {
        View {
            from_ms,
            to_ms,
            columns,
        }
    }

    #[test]
    fn a_view_covers_its_window_plus_one_point_either_side() {
        let line = points(&[0.0, 10.0, 20.0, 30.0, 40.0, 50.0], &[0.0; 6]);

        let seen = see(&line, view(15.0, 35.0, 100));
        assert_eq!(seen.points.times, [10.0, 20.0, 30.0, 40.0]);
        assert_eq!(seen.saved, 4);
        // points right on the edges are in view
        assert_eq!(
            see(&line, view(10.0, 20.0, 100)).points.times,
            [0.0, 10.0, 20.0, 30.0]
        );
    }

    #[test]
    fn a_view_past_either_end_keeps_the_nearest_point() {
        let line = points(&[100.0, 110.0], &[1.0, 2.0]);

        assert_eq!(see(&line, view(0.0, 10.0, 100)).points.times, [100.0]);
        assert_eq!(see(&line, view(500.0, 600.0, 100)).points.times, [110.0]);
    }

    #[test]
    fn a_view_a_plot_can_show_whole_has_every_point_as_saved() {
        let line = telemetry(4_000);
        let seen = see(
            &line,
            view(
                START_MS,
                START_MS + 40_000.0,
                1_000, /* room for 4,000 */
            ),
        );
        assert_eq!(seen.points, line);
        assert_eq!(seen.saved, 4_000);
    }

    #[test]
    fn a_column_keeps_its_first_lowest_highest_and_last_points_in_time_order() {
        // ten points in the first column, one in the second
        let mut times: Vec<f64> = (0..10).map(f64::from).collect();
        times.push(15.0);
        let values = [5.0, 7.0, 9.0, 1.0, 4.0, 6.0, 8.0, 2.0, 3.0, 6.0, 0.0];

        let seen = see(&points(&times, &values), view(0.0, 20.0, 2));

        assert_eq!(seen.points.times, [0.0, 2.0, 3.0, 9.0, 15.0]);
        assert_eq!(seen.points.values, [5.0, 9.0, 1.0, 6.0, 0.0]);
        assert_eq!(seen.saved, 11);
    }

    #[test]
    fn a_dense_view_is_thinned_to_saved_points_keeping_every_columns_extremes() {
        let line = telemetry(120_000);
        let columns = 1_000;
        let (from_ms, to_ms) = (START_MS + 100_000.0, START_MS + 1_100_000.0);

        let seen = see(&line, view(from_ms, to_ms, columns));

        assert_eq!(seen.saved, 100_002);
        assert!(seen.points.len() <= 4 * (columns as usize + 2));
        assert!(seen.points.is_in_time_order());
        let saved: std::collections::HashSet<(u64, u64)> = line
            .times
            .iter()
            .zip(&line.values)
            .map(|(t, v)| (t.to_bits(), v.to_bits()))
            .collect();
        let extremes = |points: &Points| {
            let mut by_column = std::collections::BTreeMap::new();
            for (&t, &v) in points.times.iter().zip(&points.values) {
                if t >= from_ms && t < to_ms {
                    let (low, high) = by_column
                        .entry(((t - from_ms) / 1_000.0) as i64)
                        .or_insert((v, v));
                    *low = v.min(*low);
                    *high = v.max(*high);
                }
            }
            by_column
        };
        for (t, v) in seen.points.times.iter().zip(&seen.points.values) {
            assert!(saved.contains(&(t.to_bits(), v.to_bits())));
        }
        assert_eq!(extremes(&seen.points), extremes(&line));
    }
}
