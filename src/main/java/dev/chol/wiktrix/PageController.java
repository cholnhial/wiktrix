package dev.chol.wiktrix;

import org.springframework.aot.hint.annotation.RegisterReflectionForBinding;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;
import java.util.concurrent.Semaphore;

/**
 * The built-in browser's way off Wikipedia: fetches another site's page and hands its HTML
 * back as JSON. The browser pulls the article out and sanitizes it before showing it.
 *
 * <p>Always JSON with {@code nosniff}, so a fetched page is never served as HTML from this origin.
 */
@RestController
@RegisterReflectionForBinding(PageFetcher.Page.class)   // native image: Jackson writes the record reflectively
class PageController {

    private final PageFetcher fetcher;
    private final Semaphore fetches;

    PageController(PageFetcher fetcher, @Value("${wiktrix.max-fetches:20}") int maxFetches) {
        this.fetcher = fetcher;
        this.fetches = new Semaphore(maxFetches);
    }

    @GetMapping(path = "/page", produces = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<?> page(@RequestParam String url,
                           @RequestHeader(name = "Sec-Fetch-Site", required = false) String fetchSite) {
        if (fetchSite != null && !fetchSite.equals("same-origin")) {
            return answer(HttpStatus.FORBIDDEN, Map.of("error", "cross-site"));   // only for Wiktrix itself
        }
        if (!fetches.tryAcquire()) {
            return answer(HttpStatus.SERVICE_UNAVAILABLE, Map.of("error", "busy"));
        }
        try {
            return answer(HttpStatus.OK, fetcher.fetch(url));
        }
        catch (PageFetcher.Failure failure) {
            return answer(statusOf(failure.code), Map.of("error", failure.code, "message", failure.getMessage()));
        }
        finally {
            fetches.release();
        }
    }

    private static HttpStatus statusOf(String code) {
        return switch (code) {
            case "bad-url" -> HttpStatus.BAD_REQUEST;
            case "blocked" -> HttpStatus.FORBIDDEN;
            case "not-html" -> HttpStatus.UNSUPPORTED_MEDIA_TYPE;
            case "too-large" -> HttpStatus.CONTENT_TOO_LARGE;
            default -> HttpStatus.BAD_GATEWAY;
        };
    }

    private static ResponseEntity<?> answer(HttpStatus status, Object body) {
        return ResponseEntity.status(status)
                .contentType(MediaType.APPLICATION_JSON)
                .header("X-Content-Type-Options", "nosniff")
                .header("Cache-Control", status == HttpStatus.OK ? "private, max-age=300" : "no-store")
                .body(body);
    }
}
