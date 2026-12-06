package dev.chol.wiktrix;

import io.spring.streamsource.Sink;
import io.spring.streamsource.Source;
import io.spring.streamsource.task.SourceTask;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import static org.hamcrest.Matchers.containsString;
import static org.mockito.BDDMockito.given;
import static org.mockito.BDDMockito.then;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class EditControllerTest {

    static final Edit ENGLISH = new Edit("enwiki", "Neo", "Trinity", false, "edit", 42, "https://en.wikipedia.org/wiki/Neo", 41, 42);

    static Source<Edit> just(Edit edit) {
        return SourceTask.fromProducer((Sink<Edit> sink) -> sink.send(edit)).start();
    }

    @Nested
    @WebMvcTest(EditController.class)
    class Streaming {

        @Autowired
        MockMvc mvc;

        @MockitoBean
        WikipediaClient wikipedia;

        @Test
        void streamsAllEditsToEnglishWikipediaAsServerSentEvents() throws Exception {
            given(wikipedia.edits(Channel.ALL, "enwiki")).willReturn(just(ENGLISH));

            mvc.perform(get("/edits"))
                    .andExpect(status().isOk())
                    .andExpect(header().string("Content-Type", containsString("text/event-stream")))
                    .andExpect(header().string("X-Accel-Buffering", "no"))
                    .andExpect(content().string(
                            "data: {\"wiki\":\"enwiki\",\"title\":\"Neo\",\"user\":\"Trinity\",\"bot\":false,"
                                    + "\"type\":\"edit\",\"sizeChange\":42,\"url\":\"https://en.wikipedia.org/wiki/Neo\",\"oldRevision\":41,\"newRevision\":42}\n\n"));
        }

        @Test
        void tunesToTheRequestedChannel() throws Exception {
            given(wikipedia.edits(Channel.SPORTS, "enwiki")).willReturn(just(ENGLISH));

            mvc.perform(get("/edits").param("channel", "sports"))
                    .andExpect(status().isOk())
                    .andExpect(content().string(containsString("\"title\":\"Neo\"")));

            then(wikipedia).should().edits(Channel.SPORTS, "enwiki");
        }

        @Test
        void refusesAnUnknownChannel() throws Exception {
            mvc.perform(get("/edits").param("channel", "nope")).andExpect(status().isBadRequest());

            then(wikipedia).shouldHaveNoInteractions();
        }

        @Test
        void listsTheChannelsInMenuOrder() throws Exception {
            mvc.perform(get("/channels"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.length()").value(Channel.values().length))
                    .andExpect(jsonPath("$[0].id").value("all"))
                    .andExpect(jsonPath("$[0].label").value("ALL EDITS"))
                    .andExpect(jsonPath("$[0].group").value("ALL"))
                    .andExpect(jsonPath("$[?(@.id == 'sports')].group").value("TOPICS"))
                    .andExpect(jsonPath("$[?(@.id == 'africa')].group").value("REGIONS"))
                    .andExpect(jsonPath("$[?(@.id == 'reverts')].group").value("SIGNALS"));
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
