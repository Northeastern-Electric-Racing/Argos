-- graphs saved through scylla for anyone using this server to reopen; each holds its points, not a Run id, since run
-- ids restart when the car database is wiped and this one is not
CREATE TABLE "saved_graph" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    -- what was graphed, such as "Run #3"
    "source" TEXT NOT NULL,
    "savedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT "saved_graph_pkey" PRIMARY KEY ("id")
);

-- a line per value of each topic; "valueIndex" is which value, as a DataType can carry several
CREATE TABLE "saved_line" (
    "id" SERIAL NOT NULL,
    "graphId" INTEGER NOT NULL,
    "topic" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "valueIndex" INTEGER NOT NULL,
    "pointCount" INTEGER NOT NULL,
    "startMs" DOUBLE PRECISION NOT NULL,
    "endMs" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "saved_line_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "saved_line_graphId_fkey" FOREIGN KEY ("graphId") REFERENCES "saved_graph"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "saved_line_graphId_idx" ON "saved_line"("graphId");

-- a line's points in runs of a few thousand, so a zoomed-in view reads only the ones it needs
CREATE TABLE "saved_block" (
    "lineId" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    -- the times this block is needed for: from the last point before it to the first one after it (the line runs on to
    -- those), or without end at the line's ends
    "fromMs" DOUBLE PRECISION NOT NULL,
    "toMs" DOUBLE PRECISION NOT NULL,
    -- packed by saved_points.rs
    "points" BYTEA NOT NULL,

    CONSTRAINT "saved_block_pkey" PRIMARY KEY ("lineId", "seq"),
    CONSTRAINT "saved_block_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "saved_line"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- already packed: compressing it again would cost every read and save next to nothing
ALTER TABLE "saved_block" ALTER COLUMN "points" SET STORAGE EXTERNAL;
