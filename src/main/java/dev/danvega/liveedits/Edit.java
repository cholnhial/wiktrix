package dev.danvega.liveedits;

import tools.jackson.databind.JsonNode;

/**
 * One change from the Wikimedia recent changes stream, trimmed to what the page shows.
 */
public record Edit(String wiki, String title, String user, boolean bot, String type, int sizeChange, String url) {

    static Edit from(JsonNode event) {
        JsonNode length = event.path("length");
        return new Edit(
                event.path("wiki").asString(""),
                event.path("title").asString(""),
                event.path("user").asString(""),
                event.path("bot").asBoolean(false),
                event.path("type").asString(""),
                length.path("new").asInt(0) - length.path("old").asInt(0),
                event.path("meta").path("uri").asString(""));
    }
}
