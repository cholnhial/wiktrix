package dev.chol.wiktrix;

import io.spring.streamsource.Source;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.aot.hint.annotation.RegisterReflectionForBinding;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Semaphore;

@RestController
@RegisterReflectionForBinding(Edit.class)   // native image: Jackson writes the record reflectively
class EditController {

    private static final Logger log = LoggerFactory.getLogger(EditController.class);

    private final WikipediaClient wikipedia;
    private final JsonMapper json;
    private final Semaphore streams;

    EditController(WikipediaClient wikipedia, JsonMapper json, @Value("${wiktrix.max-streams:50}") int maxStreams) {
        this.wikipedia = wikipedia;
        this.json = json;
        this.streams = new Semaphore(maxStreams);
    }

    /**
     * Streams one wiki's edits to the browser as Server-Sent Events.
     *
     * <p>A plain blocking loop on the request thread. With virtual threads on,
     * that thread is cheap, so holding it open for minutes costs almost nothing.
     * When the browser leaves, the next write fails, the try block exits, and the
     * Source closes the connection to Wikipedia.
     *
     * <p>Every stream holds its own connection to Wikimedia, so only
     * {@code wiktrix.max-streams} run at once. The rest get a 503.
     */
    @GetMapping(path = "/edits", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    void edits(@RequestParam(defaultValue = "enwiki") String wiki, HttpServletResponse response) throws Exception {
        if (!streams.tryAcquire()) {
            log.warn("Turned away a viewer: all streams are in use");
            response.sendError(HttpStatus.SERVICE_UNAVAILABLE.value());
            return;
        }
        try {
            stream(wiki, response);
        }
        finally {
            streams.release();
        }
    }

    private void stream(String wiki, HttpServletResponse response) throws Exception {
        response.setContentType(MediaType.TEXT_EVENT_STREAM_VALUE);
        response.setHeader("X-Accel-Buffering", "no");   // tells nginx to pass each event straight through
        OutputStream out = response.getOutputStream();
        log.info("Streaming {} on {}", wiki, Thread.currentThread());

        try (Source<Edit> edits = wikipedia.edits()) {   // closing the Source hangs up on Wikipedia
            while (edits.receiveNext()) {          // blocks until Wikipedia sends the next change
                Edit edit = edits.next();
                if (edit.wiki().equals(wiki)) {
                    send(out, edit);               // throws when the browser has gone away
                }
            }
        }
    }

    private void send(OutputStream out, Edit edit) throws IOException {
        out.write(("data: " + json.writeValueAsString(edit) + "\n\n").getBytes(StandardCharsets.UTF_8));
        out.flush();
    }
}
