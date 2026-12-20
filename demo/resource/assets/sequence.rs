// Copyright © The Daybrite Project
// SPDX-License-Identifier: CC-BY-SA-4.0

fn fibonacci(count: usize) -> Vec<u64> {
    let mut values = Vec::with_capacity(count);
    let (mut a, mut b) = (0_u64, 1_u64);

    for _ in 0..count {
        values.push(a);
        (a, b) = (b, a.saturating_add(b));
    }

    values
}

fn main() {
    for value in fibonacci(16) {
        println!("{value:>4}");
    }
}
