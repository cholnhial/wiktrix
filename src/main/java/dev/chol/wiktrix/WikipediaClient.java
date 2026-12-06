package dev.chol.wiktrix;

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
                .defaultHeader("User-Agent", "wiktrix/0.1 (+https://github.com/cholnhial/wiktrix)")
                .build();
        this.jsonMapper = jsonMapper;
    }

    /** The edits to {@code wiki} that {@code channel} lets through. Everything else is dropped before it's read into an Edit. */
    public Source<Edit> edits(Channel channel, String wiki) {
        Channel.Feed feed = channel.feed();
        return SourceTask.fromProducer((Sink<Edit> sink) -> {

            var body = client.get()
                    .uri(feed.path())
                    .accept(MediaType.APPLICATION_JSON)
                    .retrieve()
                    .body(InputStream.class);

            Objects.requireNonNull(body, "Wikipedia sent an empty response");

            try(var reader = new BufferedReader(new InputStreamReader(body, StandardCharsets.UTF_8))) {
                String line;
                while((line = reader.readLine()) != null) {
                    var event = jsonMapper.readTree(line);
                    if (channel.accepts(event, wiki)) {
                        sink.send(feed.toEdit(event));
                    }
                }
            }

        }).start();
    }

}
