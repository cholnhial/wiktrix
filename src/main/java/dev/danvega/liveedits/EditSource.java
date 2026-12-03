package dev.danvega.liveedits;

import io.spring.streamsource.AbstractSource;
import org.jspecify.annotations.Nullable;
import tools.jackson.databind.json.JsonMapper;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;

/**
 * A stream-source {@code Source} of edits, read from a Server-Sent Events body.
 *
 * <p>Each call to {@code receiveNext()} blocks until the next event arrives.
 * That's fine on a virtual thread. Closing the Source closes the connection.
 */
class EditSource extends AbstractSource<Edit> {

    private final BufferedReader reader;
    private final JsonMapper json;

    EditSource(InputStream body, JsonMapper json) {
        this.reader = new BufferedReader(new InputStreamReader(body, StandardCharsets.UTF_8));
        this.json = json;
    }

    @Override
    protected @Nullable Edit receiveItem() throws IOException {
        StringBuilder data = new StringBuilder();
        String line;
        while ((line = reader.readLine()) != null) {
            if (line.isEmpty()) {                      // a blank line ends an event
                if (!data.isEmpty()) {
                    return Edit.from(json.readTree(data.toString()));
                }
            }
            else if (line.startsWith("data:")) {       // skip "event:", "id:" and ":comment" lines
                data.append(line.substring(5).strip());
            }
        }
        return null;                                   // upstream ended, which closes the Source
    }

    @Override
    protected void handleClose(@Nullable Throwable failure) throws IOException {
        logger.info("Closing the connection to Wikipedia");
        reader.close();
    }
}
