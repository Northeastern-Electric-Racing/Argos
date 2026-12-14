-- graphs saved through scylla for anyone using this server to reopen; each holds its data, not a Run id, since run ids
-- restart when the car database is wiped and this one is not
CREATE TABLE "saved_graph" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "savedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "graph" JSONB NOT NULL,

    CONSTRAINT "saved_graph_pkey" PRIMARY KEY ("id")
);
