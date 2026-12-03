package dev.danvega.liveedits;

import io.spring.streamsource.Source;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.json.JsonMapper;

/**
 * Opens the public Wikimedia recent changes stream: every edit on every wiki, live.
 * No API key needed. See https://wikitech.wikimedia.org/wiki/Event_Platform/EventStreams_HTTP_Service
 */
@Component
class WikipediaClient {

    private final RestClient restClient = RestClient.builder()
            .baseUrl("https://stream.wikimedia.org/v2/stream")
            .defaultHeader("User-Agent", "stream-source-live-edits-demo/0.1")
            .build();

    private final JsonMapper json;

    WikipediaClient(JsonMapper json) {
        this.json = json;
    }

    Source<Edit> edits() {
        return restClient.get()
                .uri("/recentchange")
                .accept(MediaType.TEXT_EVENT_STREAM)
                .exchange((request, response) -> {
                    if (!response.getStatusCode().is2xxSuccessful()) {
                        response.close();
                        throw new IllegalStateException("Wikipedia stream returned " + response.getStatusCode());
                    }
                    return new EditSource(response.getBody(), json);
                }, false);   // false: keep the response open, the Source closes it
    }
}
