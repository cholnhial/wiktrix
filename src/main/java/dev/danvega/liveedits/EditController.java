package dev.danvega.liveedits;

import io.spring.streamsource.Source;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

@RestController
class EditController {

    private static final Logger log = LoggerFactory.getLogger(EditController.class);

    private final WikipediaClient wikipedia;
    private final JsonMapper json;

    EditController(WikipediaClient wikipedia, JsonMapper json) {
        this.wikipedia = wikipedia;
        this.json = json;
    }

    /**
     * Streams one wiki's edits to the browser as Server-Sent Events.
     *
     * <p>A plain blocking loop on the request thread. With virtual threads on,
     * that thread is cheap, so holding it open for minutes costs almost nothing.
     * When the browser leaves, the next write fails, the try block exits, and the
     * Source closes the connection to Wikipedia.
     */
    @GetMapping(path = "/edits", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    void edits(@RequestParam(defaultValue = "enwiki") String wiki, HttpServletResponse response) throws Exception {
        response.setContentType(MediaType.TEXT_EVENT_STREAM_VALUE);
        OutputStream out = response.getOutputStream();
        log.info("Streaming {} on {}", wiki, Thread.currentThread());

        int sent = 0;
        try (Source<Edit> edits = wikipedia.edits()) {
            while (edits.receiveNext()) {          // blocks until Wikipedia sends the next change
                Edit edit = edits.next();
                if (edit.wiki().equals(wiki)) {
                    send(out, edit);               // throws when the browser has gone away
                    sent++;
                }
            }
        }
        catch (IOException ex) {
            log.info("Browser left: {}", ex.getClass().getSimpleName());
        }
        finally {
            log.info("Stopped {} after {} edits", wiki, sent);
        }
    }

    private void send(OutputStream out, Edit edit) throws IOException {
        out.write(("data: " + json.writeValueAsString(edit) + "\n\n").getBytes(StandardCharsets.UTF_8));
        out.flush();
    }
}
