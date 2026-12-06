package dev.chol.wiktrix;

import io.spring.streamsource.Sink;
import io.spring.streamsource.task.SourceTask;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.mockito.BDDMockito.given;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class EditControllerTest {

    static final Edit ENGLISH = new Edit("enwiki", "Neo", "Trinity", false, "edit", 42, "https://en.wikipedia.org/wiki/Neo", 41, 42);
    static final Edit GERMAN = new Edit("dewiki", "Morpheus", "Tank", true, "new", -7, "https://de.wikipedia.org/wiki/Morpheus", 0, 7);

    @Nested
    @WebMvcTest(EditController.class)
    class Streaming {

        @Autowired
        MockMvc mvc;

        @MockitoBean
        WikipediaClient wikipedia;

        @Test
        void streamsOnlyTheRequestedWikiAsServerSentEvents() throws Exception {
            given(wikipedia.edits()).willReturn(SourceTask.fromProducer((Sink<Edit> sink) -> {
                sink.send(GERMAN);
                sink.send(ENGLISH);
            }).start());

            mvc.perform(get("/edits"))
                    .andExpect(status().isOk())
                    .andExpect(header().string("Content-Type", containsString("text/event-stream")))
                    .andExpect(header().string("X-Accel-Buffering", "no"))
                    .andExpect(content().string(
                            "data: {\"wiki\":\"enwiki\",\"title\":\"Neo\",\"user\":\"Trinity\",\"bot\":false,"
                                    + "\"type\":\"edit\",\"sizeChange\":42,\"url\":\"https://en.wikipedia.org/wiki/Neo\",\"oldRevision\":41,\"newRevision\":42}\n\n"))
                    .andExpect(content().string(not(containsString("dewiki"))));
        }
    }

    @Nested
    @WebMvcTest(controllers = EditController.class, properties = "wiktrix.max-streams=0")
    class Full {

        @Autowired
        MockMvc mvc;

        @MockitoBean
        WikipediaClient wikipedia;

        @Test
        void answers503WhenEveryStreamIsTaken() throws Exception {
            mvc.perform(get("/edits")).andExpect(status().isServiceUnavailable());
        }
    }
}
