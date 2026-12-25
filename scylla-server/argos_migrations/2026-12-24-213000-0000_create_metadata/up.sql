-- the kinds of experimental metadata being collected
CREATE TABLE "metadata_kind" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "metadata_kind_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "metadata_kind_name_key" UNIQUE ("name")
);

-- one row per record, in a partition per kind ("metadata_<kind id>"), which scylla adds with the kind: a kind's size is
-- its own, and dropping one gives its disk back at once. With one kind to a partition, the primary key is also the
-- index for reading a kind by time, and makes a batch sent twice store once. No run id: they restart when the car
-- database is wiped and this one is not, so a run's records are the ones between its start and the next run's
CREATE TABLE "metadata" (
    "time" TIMESTAMPTZ NOT NULL,
    "kindId" INTEGER NOT NULL,
    -- what the record is from, such as a viewer or a tire, or '' when the kind has only one
    "source" TEXT NOT NULL,
    "data" JSONB NOT NULL,

    CONSTRAINT "metadata_pkey" PRIMARY KEY ("time", "kindId", "source")
) PARTITION BY LIST ("kindId");
