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
                 "length":{"old":1000,"new":1250},"revision":{"old":1199,"new":1200},
                 "meta":{"uri":"https://en.wikipedia.org/wiki/Neo_(The_Matrix)"}}
                """));

        assertThat(edit).isEqualTo(new Edit("enwiki", "Neo (The Matrix)", "Trinity", false, "edit", 250,
                "https://en.wikipedia.org/wiki/Neo_(The_Matrix)", 1199, 1200));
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
        assertThat(edit.oldRevision()).isZero();
        assertThat(edit.newRevision()).isZero();
    }

    @Test
    void aNewPageHasNoOldRevision() {
        Edit edit = Edit.from(json.readTree("""
                {"wiki":"enwiki","title":"Nebuchadnezzar","user":"Tank","type":"new",
                 "length":{"new":300},"revision":{"new":42},"meta":{"uri":"https://en.wikipedia.org/wiki/Nebuchadnezzar"}}
                """));

        assertThat(edit.oldRevision()).isZero();
        assertThat(edit.newRevision()).isEqualTo(42);
    }

    @Test
    void readsAnEditFromATopicPrediction() {
        Edit edit = Edit.fromPrediction(json.readTree("""
                {"wiki_id":"enwiki","page_change_kind":"edit",
                 "meta":{"uri":"https://en.wikipedia.org/wiki/Neo_(The_Matrix)"},
                 "page":{"page_title":"Neo_(The_Matrix)","namespace_id":0},
                 "revision":{"rev_id":1200,"rev_parent_id":1199,"rev_size":1250,
                             "editor":{"user_text":"Trinity","is_bot":false,"edit_count":6741}},
                 "prior_state":{"revision":{"rev_id":1199,"rev_size":1000}},
                 "predicted_classification":{"predictions":["Culture.Media.Films"]}}
                """));

        assertThat(edit).isEqualTo(new Edit("enwiki", "Neo (The Matrix)", "Trinity", false, "edit", 250,
                "https://en.wikipedia.org/wiki/Neo_(The_Matrix)", 1199, 1200));
    }
}
