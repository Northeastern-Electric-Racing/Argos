# Scylla Server

The backend for argos, processes data storing it into the database, sends messages over siren to the car, and broadcasts data and metadata to the frontend.

---

## Quickstart

[Install rust](https://www.rust-lang.org/tools/install)

### Extensions to install

Please install by searching that id(s) in vs code extensions.

rust analysizer: `rust-lang.rust-analyzer`

##### Windows only

Download PostgreSQL: (https://www.enterprisedb.com/downloads/postgres-postgresql-downloads)

In powershell run:

1. $env:PQ_LIB_DIR = "C:\ProgramFiles\PostgreSQL\18\lib"
2. [System.Environment]::SetEnvironmentVariable("PQ_LIB_DIR", "C:\ProgramFiles\PostgreSQL\18\lib", "User")

Make sure that the file path is correct and points to your PostgreSQL's lib folder before you run these commands.
Your file path may not match the ones above exactly, but will look similar.

In scylla-server run:

```
cargo clean
```

### Run the app

In scylla-server run:

```
cargo run
```

And you're done!

---

## Development Guide

This section should be your first refrence when developing or running into development issues.

---

### Test this app

#### Get started with DB:

We use diesel, for our ORM: [diesel docs](https://diesel.rs/guides/getting-started).

However, when creating schema changes to the car database please use charybdis, [Charybdis README](../charybdis/README.md).

#### The argos database:

The argos database holds Argos-only data, such as tracks and laps, in its own Postgres container (`argos-db` in `compose/compose.yml`). It is not car telemetry: it is not uploaded to the cloud, not in Grafana, and not managed by charybdis. Its data is a bind mount, so `down -v` keeps it; wipe it with `sudo rm -rf compose/argos-db-data` (its files belong to the container's postgres user).

Scylla connects to `ARGOS_DATABASE_URL`, retrying in the background until it answers, and runs its migrations from `argos_migrations/`, so a deploy needs no manual SQL. Without it, scylla runs as before and only the map has no tracks. For `cargo run`, set it to the container, `postgresql://postgres:password@127.0.0.1:5433/postgres`.

To change its schema, add a Diesel migration instead of a charybdis one:

```
diesel migration generate --config-file diesel.argos.toml <migration_name>
```

Write its `up.sql` and `down.sql`, then `diesel migration run --config-file diesel.argos.toml --database-url <ARGOS_DATABASE_URL>` applies it and regenerates `src/argos_schema.rs`.

#### Metadata kinds:

Experimental metadata (Argos-only data that isn't car telemetry) shares the argos database's one `metadata` table, each row tagged with its kind and holding its data as JSON. To add a kind, write its type in a file in `src/metadata_kinds/` and list it in `KINDS`: it needs no migration, routes or storage code. `GET /metadata` lists the kinds with an example of each, `PUT /metadata/{kind}/add` saves a list of `{ "timeMs", "data" }`, and `GET /metadata/{kind}` reads them back, newest first (`fromMs`, `toMs`, `limit`, and `page` from the last list's `nextPage`).

#### Tests:

- Unit tests need no database and run in parallel: `cargo test`.
- Integration tests (`tests/integration/`) need Postgres. They wait for the car and argos databases (`DATABASE_URL`, `ARGOS_DATABASE_URL`), migrate them as scylla does on startup, and share them, so they run one at a time: `cargo test --test integration -- --test-threads=1`. Plain `cargo test` skips them.
- `./integration_test.sh` starts throwaway databases and runs both.

#### Mock GPS:

With the `scylla-dev` stack up, `cargo run --bin gps_mock` publishes mock fixes to the local Zenoh router (via `./zenoh.json5`) on `TPU/GPS/Location` every 100 ms, driving laps of a loop, so the map and lap timing work without the car. It is a dev tool: the Docker image ships only `scylla-server`.

<!-- #### Test it yourself!

You can send your own messages to the app running in production mode, and test how the client, database, etc. reacts!

Follow this confluence doc: https://nerdocs.atlassian.net/wiki/spaces/NER/pages/473727054/How+to+run+data+through+Argos+without+the+car -->

---

#### View threads and resources

1. Build or run as: `RUSTFLAGS="--cfg tokio_unstable" cargo run --features top`
2. Install tokio console: ex `cargo install --locked tokio-console`
3. Run app and `tokio-console`

---

### Logging

#### Debug logging / Activate logs

Modify the RUST_LOG env variable. Usually you dont want third party crate logs, so `RUST_LOG=none,scylla_server=trace`. You can replace both none and trace with the levels you want. The levels are:

- none: not a darn thing
- trace: very verbose, could print on every message, which would flood the log especially if run on a server receiving millions of the cars messages
- debug: helpful info not constantly printed in high load situations, good for periodic task info or init/end status checks
- info: user-facing info that is optional, usually to notify of a setting change or whatnot
- warn: info the user should take note of as an error may have occured
- error: a critical byt survivable issue in the application

#### Develop with logs

When developing, take advantage of easy logging. Use `debug!`, `trace!` etc macros. with anything you may need, but be sure to abide by the conventions above when making a final PR.

Have an async function that takes time and is somewhat important for performance? Use tracing::instrument macro on the function definition to capture performance data.

## Deploy this app

See [main README](../README.md).

#### Env variables & CLI Customization

- `SOURCE_DATABASE_URL` The timescale URL
- `RUST_LOG=none,scylla_server=<LEVEL>` levels of logging for this create, see above

**See `cargo run -- -h` for other variables and settings to change!**
