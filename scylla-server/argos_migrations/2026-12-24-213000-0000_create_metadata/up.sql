-- every kind of experimental metadata; scylla checks a payload against its kind (src/metadata_kinds) before saving it,
-- so a new kind needs no migration
CREATE TABLE "metadata" (
    "id" BIGSERIAL NOT NULL,
    "time" TIMESTAMPTZ NOT NULL,
    -- the version of its kind's payload this row was saved as
    "version" SMALLINT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,

    CONSTRAINT "metadata_pkey" PRIMARY KEY ("id")
);

-- keeps each kind's rows together in time order, so reading one never walks past another's
CREATE INDEX "metadata_kind_time_id_idx" ON "metadata" ("kind", "time", "id");
