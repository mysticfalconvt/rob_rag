#!/bin/sh
set -e

# ── Drop root ────────────────────────────────────────────────────────────────
# The container starts as root only to fix ownership, then re-runs this script
# as an unprivileged user. Which user:
#   PUID/PGID if set (e.g. PUID=99 PGID=100 for Unraid's nobody:users), else
#   the owner of the mounted documents folder, else the image's "node" user.
# If that user cannot write to the documents folder, the app keeps running as
# root (as before) and logs a warning, rather than breaking uploads/notes.
if [ "$(id -u)" = "0" ] && [ "${RUN_AS_ROOT:-false}" != "true" ]; then
    DOCS="${DOCUMENTS_FOLDER_PATH:-/app/documents}"
    if [ -n "$PUID" ]; then
        RUN_UID="$PUID"
        RUN_GID="${PGID:-$PUID}"
    elif [ -d "$DOCS" ] && [ "$(stat -c %u "$DOCS")" != "0" ]; then
        RUN_UID="$(stat -c %u "$DOCS")"
        RUN_GID="$(stat -c %g "$DOCS")"
    else
        RUN_UID="$(id -u node)"
        RUN_GID="$(id -g node)"
    fi

    # Paths inside the image the app writes to
    chown -R "$RUN_UID:$RUN_GID" /app/prisma /app/.next 2>/dev/null || true
    # The documents folder and the subfolders the app writes to must be
    # writable (folders created while the app ran as root are root-owned).
    NOT_WRITABLE=""
    for d in "$DOCS" "$DOCS/.assistant" "$DOCS/Notes" "$DOCS/File Uploads"; do
        if [ -d "$d" ] && ! su-exec "$RUN_UID:$RUN_GID" test -w "$d"; then
            NOT_WRITABLE="$NOT_WRITABLE \"$d\""
        fi
    done
    # Files the app rewrites (memories, skills, notes) left root-owned by
    # earlier versions
    for d in "$DOCS/.assistant" "$DOCS/Notes" "$DOCS/File Uploads"; do
        if [ -d "$d" ] && [ "$RUN_UID" != "0" ] && [ -n "$(find "$d" -user 0 -print 2>/dev/null | head -n 1)" ]; then
            NOT_WRITABLE="$NOT_WRITABLE \"$d\" (has root-owned files)"
        fi
    done
    if [ -n "$NOT_WRITABLE" ]; then
        echo "================================"
        echo "WARNING: user $RUN_UID:$RUN_GID cannot write to:$NOT_WRITABLE"
        echo "Running as root. To run unprivileged, set PUID/PGID to the owner"
        echo "of the documents volume (or chown it), or set RUN_AS_ROOT=true to"
        echo "silence this warning."
        echo "================================"
    else
        echo "Running as uid $RUN_UID gid $RUN_GID"
        export HOME=/tmp
        exec su-exec "$RUN_UID:$RUN_GID" "$0" "$@"
    fi
fi

# Copy the schema and migrations baked into the image onto the mounted volume,
# so new migrations are available after an image update.
mkdir -p /app/prisma/migrations
echo "Syncing Prisma schema and migrations..."
cp /app/prisma-schema/schema.prisma /app/prisma/schema.prisma
cp -r /app/prisma-schema/migrations/* /app/prisma/migrations/ 2>/dev/null || true

# Current migration status (informational).
echo "Checking migration status..."
./node_modules/.bin/prisma migrate status || true

# Apply pending migrations. Stop the container if this fails, rather than
# starting the app against a half-migrated database.
echo "Running database migrations..."
if ! ./node_modules/.bin/prisma migrate deploy; then
    echo "================================"
    echo "ERROR: Migration failed! Check the output above."
    echo "================================"
    exit 1
fi

# Drift check, read-only: compare the live database with schema.prisma.
# Exit codes from `migrate diff --exit-code`: 0 = in sync, 2 = differs, 1 = error.
echo "Checking for schema drift..."
set +e
./node_modules/.bin/prisma migrate diff \
    --from-schema-datasource /app/prisma/schema.prisma \
    --to-schema-datamodel /app/prisma/schema.prisma \
    --exit-code > /dev/null
DRIFT=$?
set -e

if [ "$DRIFT" -eq 0 ]; then
    echo "Schema is in sync with database"
elif [ "$DRIFT" -eq 2 ]; then
    echo "================================"
    echo "Schema drift detected - synchronizing..."
    echo "================================"
    # No --accept-data-loss: additive drift is fixed automatically, but a
    # change that would drop data stops the deploy for a human to look at.
    if ! ./node_modules/.bin/prisma db push --skip-generate; then
        echo "ERROR: Could not sync schema drift without data loss. Resolve it with a migration."
        exit 1
    fi
    echo "Schema drift resolved"
else
    echo "ERROR: Drift check failed (prisma migrate diff exit code $DRIFT)"
    exit 1
fi

echo "================================"
echo "Migrations completed successfully"
echo "================================"

echo "Starting application..."
exec ./node_modules/.bin/next start
