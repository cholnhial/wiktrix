package dev.chol.wiktrix;

import tools.jackson.databind.JsonNode;

/**
 * One change from the stream. {@code oldRevision} and {@code newRevision} are the revision ids either side
 * of an edit (0 when there isn't one, as for a new page or a log entry), so the browser can show what changed.
 */
public record Edit(String wiki, String title, String user, boolean bot, String type, int sizeChange, String url,
                   long oldRevision, long newRevision) {

    static Edit from(JsonNode event) {
        JsonNode length = event.path("length");
        JsonNode revision = event.path("revision");
        return new Edit(
                event.path("wiki").asString(""),
                event.path("title").asString(""),
                event.path("user").asString(""),
                event.path("bot").asBoolean(false),
                event.path("type").asString(""),
                length.path("new").asInt(0) - length.path("old").asInt(0),
                event.path("meta").path("uri").asString(""),
                revision.path("old").asLong(0),
                revision.path("new").asLong(0));
    }

    /** Reads an article edit off the topic stream, which describes the revision before and after it. */
    static Edit fromPrediction(JsonNode event) {
        JsonNode revision = event.path("revision");
        JsonNode editor = revision.path("editor");
        JsonNode prior = event.path("prior_state").path("revision");
        return new Edit(
                event.path("wiki_id").asString(""),
                event.path("page").path("page_title").asString("").replace('_', ' '),
                editor.path("user_text").asString(""),
                editor.path("is_bot").asBoolean(false),
                "edit",
                revision.path("rev_size").asInt(0) - prior.path("rev_size").asInt(0),
                event.path("meta").path("uri").asString(""),
                revision.path("rev_parent_id").asLong(prior.path("rev_id").asLong(0)),
                revision.path("rev_id").asLong(0));
    }
}
