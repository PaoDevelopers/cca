# YK Pao School Co-curricular Activities Selections System

[Main repo](https://github.com/PaoDevelopers/cca)

## Build

You need [Go](https://go.dev) 1.27,
[npm](https://www.npmjs.com/),
and [sqlc](https://docs.sqlc.dev/en/latest/overview/install.html).

Run `make` to build, and `make clean` to remove what it built.

## Checks

On top of the build requirements it needs
[golangci-lint](https://golangci-lint.run),
a PostgreSQL the current user can create databases on,
and a browser in `PATH` for the end-to-end tests
(`chromium`, `chromium-browser` or `google-chrome`).

## Web development

Store a cookie by visiting the backend first,
then you should be able to use the vite development server.

You need to set up a few environment variables
as seen in `ui/dev.ts`.

## Running without the identity provider

`./cca -dev-login` adds a form to the sign-in pages
that signs you in as any account you name,
without contacting the identity provider.
The domain rule, the administrator list and the student roster
still apply.
It refuses to start unless `listen.address`
is a loopback address such as `127.0.0.1:8080`.
Never use it on a server other people can reach.

## Configuration and setup

Copy `cca.conf.example` to `cca.conf`
and adapt it to your environment.
Every `CHANGE-ME` in it has to be replaced;
left alone, the process refuses to start
rather than running on a placeholder.

`cca.conf` is not tracked:
the signing key is a secret,
and the administrator list names real people.

Note that this service
does not have automatic database schema migrations.
Instance administrators run the schema and the migrations themselves.

### Health checks

- `GET /healthz`: is the process alive?
  no database. Restarting is the fix when this fails, and only when
  this fails.
- `GET /readyz`: can it serve right now?

### Reverse proxies

We recommend **not** using reverse proxies.
If you must, make sure they handle WebSocket correctly.

## To do

From the CCA department's December 2026 requests.
Ranked by urgency, then by what blocks what, then by effort;
work from the top.

### P1: PowerSchool exports and what they need

- [ ] Enrollments export in PowerSchool's format,
      ideally the same format as the pre-coded import,
      so one file updates both ways.
      Small: `/admin/api/enrollments/export` already re-imports here;
      check its columns against what PowerSchool accepts.
- [ ] Record whether each course is led by staff,
      a student leader or someone external.
      Blocks the activities export; does not need the staff list.
- [ ] Activities export in PowerSchool's format.

### P2: Saves manual work on every import

- [ ] Keep all clashes at once, rather than one by one.
- [ ] When keeping a student in a full course,
      offer to raise its capacity to fit.
- [ ] Replace the enrollment policy labels with
      Pre-coded (uploads), Own pick (students' own) and Admin added (staff).
      All count towards requirements; students do not see them.

### P3: Needed, blocks nothing urgent

- [ ] Requirements adjustment for a student,
      with a tick box, notes on what is required and why,
      and a manual OK that counts as neither OK nor unsatisfied.
      It turns to a red "Verify" if the student's activities change.
- [ ] Any number of support teachers with e-mail addresses on a course,
      beside the one lead teacher,
      and include them when copying addresses.
- [ ] Filter courses by staff-led, student-led and external-led.
      Small once P1 records it.

### P4: Staff list, only after everything above

- [ ] A staff page and table, imported from CSV or Excel,
      with the types Staff, Student Leader and External.
- [ ] Pick course teachers from the staff list only.
- [ ] Enroll student leaders in the course they lead,
      raising its capacity by one for each.

### Not a priority

- [ ] A waitlist, in the order students tried to sign up.
