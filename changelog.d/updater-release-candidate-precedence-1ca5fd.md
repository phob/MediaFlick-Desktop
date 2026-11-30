### Fixed

- The in-app update check now ranks versions by SemVer, so a computer running a release candidate such as `0.2.3-rc.1` is offered the final `0.2.3` once it becomes the Latest release, and is never offered an older one. Before, a release candidate ignored its own final release.
