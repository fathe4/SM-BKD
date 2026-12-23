# Local database stack

Postgres + PostGIS (127.0.0.1:54322), PostgREST behind an nginx gateway (http://localhost:8080) and Redis (6379).

    docker compose -f selfhost/docker-compose.local.yml --env-file selfhost/.env up -d

`init/*.sql` runs only when the database volume is empty. To rebuild from scratch (deletes local data), add `down -v` first.

The schema is reconstructed from `src/types/supabase.ts` and the migration scripts, not dumped from a real database:
column defaults, delete rules and the SQL functions in `init/40-functions.sql` are inferred.
Supabase Auth/Storage are not included (the app uses its own JWT auth and Cloudinary).

## Test accounts (local only, created during setup)

`alice@example.test` and `bob@example.test`, password `LocalTest@12345`. They are friends and have a post and a chat.
