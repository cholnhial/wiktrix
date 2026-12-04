package dev.danvega.liveedits;

import io.spring.streamsource.Sink;
import io.spring.streamsource.Source;
import io.spring.streamsource.task.SourceTask;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.json.JsonMapper;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Objects;

import static java.nio.charset.StandardCharsets.UTF_8;

/**
 * Opens the public Wikimedia recent changes stream: every edit on every wiki, live.
 * No API key needed. See https://wikitech.wikimedia.org/wiki/Event_Platform/EventStreams_HTTP_Service
 */
@Component
class WikipediaClient {

    private final RestClient client;
    private final JsonMapper jsonMapper;

    WikipediaClient(RestClient.Builder builder, JsonMapper jsonMapper) {
        this.client = builder
                .baseUrl("https://stream.wikimedia.org/v2/stream")
                .defaultHeader("User-Agent", "stream-source-live-edits-demo/0.1")
                .build();
        this.jsonMapper = jsonMapper;
    }

    public Source<Edit> edits() {
        return SourceTask.fromProducer((Sink<Edit> sink) -> {

            var body = client.get()
                    .uri("/recentchange")
                    .accept(MediaType.APPLICATION_JSON)
                    .retrieve()
                    .body(InputStream.class);

            Objects.requireNonNull(body, "Wikipedia sent an empty response");

            try(var reader = new BufferedReader(new InputStreamReader(body, StandardCharsets.UTF_8))) {
                String line;
                while((line = reader.readLine()) != null) {
                    sink.send(Edit.from(jsonMapper.readTree(line)));
                }
            }

        }).start();
    }

}
