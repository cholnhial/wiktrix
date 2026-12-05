package dev.chol.wiktrix;

import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class PageControllerTest {

    @Nested
    @WebMvcTest(PageController.class)
    class Fetching {

        @Autowired
        MockMvc mvc;

        @MockitoBean
        PageFetcher fetcher;

        @Test
        void returnsThePageAsJsonThatBrowsersWontSniff() throws Exception {
            given(fetcher.fetch("https://example.com/a")).willReturn(new PageFetcher.Page("https://example.com/b", "<p>hi</p>"));

            mvc.perform(get("/page").param("url", "https://example.com/a").header("Sec-Fetch-Site", "same-origin"))
                    .andExpect(status().isOk())
                    .andExpect(header().string("Content-Type", "application/json"))
                    .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                    .andExpect(jsonPath("$.url").value("https://example.com/b"))
                    .andExpect(jsonPath("$.html").value("<p>hi</p>"));
        }

        @Test
        void mapsEachFailureToAStatus() throws Exception {
            expect("bad-url", 400);
            expect("blocked", 403);
            expect("not-html", 415);
            expect("too-large", 413);
            expect("unreachable", 502);
        }

        @Test
        void refusesOtherSites() throws Exception {
            mvc.perform(get("/page").param("url", "https://example.com/").header("Sec-Fetch-Site", "cross-site"))
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.error").value("cross-site"));
            verifyNoInteractions(fetcher);
        }

        private void expect(String code, int status) throws Exception {
            String url = "https://example.com/" + code;
            given(fetcher.fetch(url)).willThrow(new PageFetcher.Failure(code, "because"));
            mvc.perform(get("/page").param("url", url))
                    .andExpect(status().is(status))
                    .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                    .andExpect(jsonPath("$.error").value(code));
        }
    }

    @Nested
    @WebMvcTest(controllers = PageController.class, properties = "wiktrix.max-fetches=0")
    class Busy {

        @Autowired
        MockMvc mvc;

        @MockitoBean
        PageFetcher fetcher;

        @Test
        void answers503WhenEveryFetchIsTaken() throws Exception {
            mvc.perform(get("/page").param("url", "https://example.com/"))
                    .andExpect(status().isServiceUnavailable())
                    .andExpect(jsonPath("$.error").value("busy"));
        }
    }
}
