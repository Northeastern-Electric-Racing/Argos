// @generated automatically by Diesel CLI.

diesel::table! {
    lap (id) {
        id -> Int4,
        runId -> Int4,
        trackId -> Int4,
        startMs -> Float8,
        endMs -> Float8,
    }
}

diesel::table! {
    saved_block (lineId, seq) {
        lineId -> Int4,
        seq -> Int4,
        fromMs -> Float8,
        toMs -> Float8,
        points -> Bytea,
    }
}

diesel::table! {
    saved_graph (id) {
        id -> Int4,
        name -> Text,
        source -> Text,
        savedAt -> Timestamptz,
    }
}

diesel::table! {
    saved_line (id) {
        id -> Int4,
        graphId -> Int4,
        topic -> Text,
        unit -> Text,
        valueIndex -> Int4,
        pointCount -> Int4,
        startMs -> Float8,
        endMs -> Float8,
    }
}

diesel::table! {
    track (id) {
        id -> Int4,
        name -> Text,
        startLine -> Nullable<Array<Nullable<Float8>>>,
        finishLine -> Nullable<Array<Nullable<Float8>>>,
    }
}

diesel::joinable!(lap -> track (trackId));
diesel::joinable!(saved_block -> saved_line (lineId));
diesel::joinable!(saved_line -> saved_graph (graphId));

diesel::allow_tables_to_appear_in_same_query!(lap, saved_block, saved_graph, saved_line, track,);
