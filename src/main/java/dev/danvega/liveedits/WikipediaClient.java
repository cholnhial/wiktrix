package dev.danvega.liveedits;

import io.spring.streamsource.Source;
import io.spring.streamsource.task.SourceTask;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.json.JsonMapper;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;

import static java.nio.charset.StandardCharsets.UTF_8;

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
        return SourceTask.<Edit>fromProducer(sink -> {
            InputStream body = restClient.get()
                    .uri("/recentchange")
                    .accept(MediaType.APPLICATION_JSON)    // one edit per line, as plain JSON
                    .retrieve()
                    .body(InputStream.class);
            try (var reader = new BufferedReader(new InputStreamReader(body, UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {     // blocks until the next edit arrives
                    sink.send(Edit.from(json.readTree(line)));
                }
            }
        }).start();
    }
}
