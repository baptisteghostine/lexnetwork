# LinkedIn profile responses

Shaped the way LinkedIn's web app's own profile responses are publicly
described — the newer "dash" form (`dash-full.json`, `dash-empty.json`,
`top-card.json`) and the older one (`legacy-view.json`). They were written
by hand: the build sandbox cannot reach LinkedIn, so none of them was
captured from it, and no real person is in them. The reader
(`src/lib/linkedin/voyager-profile.ts`) looks for records by what they
carry rather than where they sit, so that a real response which differs
in its wrapping still reads.
