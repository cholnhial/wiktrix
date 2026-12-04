package dev.chol.wiktrix;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;

class EditTest {

    private final JsonMapper json = JsonMapper.builder().build();

    @Test
    void readsAnEdit() {
        Edit edit = Edit.from(json.readTree("""
                {"wiki":"enwiki","title":"Neo (The Matrix)","user":"Trinity","bot":false,"type":"edit",
                 "length":{"old":1000,"new":1250},"meta":{"uri":"https://en.wikipedia.org/wiki/Neo_(The_Matrix)"}}
                """));

        assertThat(edit).isEqualTo(new Edit("enwiki", "Neo (The Matrix)", "Trinity", false, "edit", 250,
                "https://en.wikipedia.org/wiki/Neo_(The_Matrix)"));
    }

    @Test
    void readsARemovalByABot() {
        Edit edit = Edit.from(json.readTree("""
                {"wiki":"enwiki","title":"Zion","user":"SentinelBot","bot":true,"type":"edit",
                 "length":{"old":500,"new":413},"meta":{"uri":"https://en.wikipedia.org/wiki/Zion"}}
                """));

        assertThat(edit.bot()).isTrue();
        assertThat(edit.sizeChange()).isEqualTo(-87);
    }

    @Test
    void categorizeChangesHaveNoLength() {
        Edit edit = Edit.from(json.readTree("""
                {"wiki":"enwiki","title":"Category:Hackers","user":"Morpheus","type":"categorize",
                 "meta":{"uri":"https://en.wikipedia.org/wiki/Category:Hackers"}}
                """));

        assertThat(edit.type()).isEqualTo("categorize");
        assertThat(edit.sizeChange()).isZero();
        assertThat(edit.bot()).isFalse();
    }
}
