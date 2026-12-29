# Time-zone golden tests

These scripts regenerate `tz_golden_tests.blood` from Node's own answers, so
the Blood port's local time (`tz_*.blood`) can be checked byte for byte after
a Node, ICU, or tz database update.

## What is compared

Node takes local time from ICU. For each zone in `ref.mjs`, the golden tests
check, at fixed instants from the year -271821 to 275760 and at both sides of
every offset change in sample years from 1916 to 2500:

* `new Date(ms).getTimezoneOffset()`.
* `new Date(ms).toLocaleString()` in `en-US` and `en-GB`, through
  `js_date_locale` and a `LocalClock` built by `TzZone.local_clock`.
* The zone abbreviation, against the C library's `date +%Z`. ICU's own short
  names come from CLDR (`GMT+1` in `en-GB`), and no page uses them.

They also check how Node resolves 25 `TZ` values on the host, including an
unset `TZ`, absolute paths, POSIX rules, and wrong-case names.

Each zone's TZif bytes are embedded in the test file, so the tests do not
depend on the machine that runs them. ICU reads its own copy of the tz
database (`process.versions.tz`), and the system's zoneinfo can be newer; the
header of `tz_golden_tests.blood` records both versions.

Two kinds of row are left out of the formatting tests, and `gen.mjs` lists
them when it runs:

* Instants whose offset has seconds (local mean time, before about 1900),
  because `LocalClock` holds whole minutes.
* Instants before the year 1, because Node prints those years without an era.

## Regenerate

To regenerate, run these commands from the repository root:

```sh
T="$(mktemp -d)"
env -u LANG -u LC_ALL -u LC_MESSAGES node tools/goldens/tz/ref.mjs > "$T/ref.json"
node tools/goldens/tz/gen.mjs "$T/ref.json" tz_golden_tests.blood
blood test tz_golden_tests.blood tz_tests.blood
```

The `TZ` resolution cases depend on the host's `/etc/localtime`, which `ref.mjs`
records. `ref.mjs` reads only zoneinfo files and starts Node with no Meridian
code, so it never touches Meridian's config or state.
