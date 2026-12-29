### Changed

- Pull request checks skip the jobs a change cannot affect and reuse compiled dependencies. The macOS build and tests run every night and in each release instead of on every change.
- Release builds download the bundled Windows libmpv, built once per recipe and verified, instead of rebuilding it each time. Its licenses, notices and corresponding sources ship as before.
