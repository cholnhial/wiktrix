package dev.danvega.liveedits;

import io.spring.streamsource.Source;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class EditSourceTest {

    // The shape Wikimedia sends: a comment, then events made of event/id/data lines and a blank line
    static final String STREAM = """
            :ok

            event: message
            id: [{"topic":"eqiad.mediawiki.recentchange","partition":0}]
            data: {"wiki":"enwiki","title":"Java (programming language)","user":"Ada","bot":false,"type":"edit","length":{"old":100,"new":142},"meta":{"uri":"https://en.wikipedia.org/wiki/Java"}}

            event: message
            id: [{"topic":"eqiad.mediawiki.recentchange","partition":0}]
            data: {"wiki":"dewiki","title":"Spring","user":"RobotBot","bot":true,"type":"edit","length":{"old":50,"new":20},"meta":{"uri":"https://de.wikipedia.org/wiki/Spring"}}

            """;

    @Test
    void readsEachEventAsAnEditUntilTheStreamEnds() throws Exception {
        List<Edit> edits = new ArrayList<>();
        try (Source<Edit> source = new EditSource(stream(), JsonMapper.builder().build())) {
            while (source.receiveNext()) {
                edits.add(source.next());
            }
        }

        assertThat(edits).containsExactly(
                new Edit("enwiki", "Java (programming language)", "Ada", false, "edit", 42, "https://en.wikipedia.org/wiki/Java"),
                new Edit("dewiki", "Spring", "RobotBot", true, "edit", -30, "https://de.wikipedia.org/wiki/Spring"));
    }

    @Test
    void closingEarlyStopsTheSource() throws Exception {
        Source<Edit> source = new EditSource(stream(), JsonMapper.builder().build());
        assertThat(source.receiveNext()).isTrue();
        source.close();
        assertThat(source.receiveNext()).isFalse();
    }

    private static ByteArrayInputStream stream() {
        return new ByteArrayInputStream(STREAM.getBytes(StandardCharsets.UTF_8));
    }
}
