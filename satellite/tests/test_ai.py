from types import SimpleNamespace

import pytest

import ai


class _FakeChain:
    def __init__(self, responses):
        self._responses = list(responses)
        self.calls = []

    def invoke(self, payload):
        self.calls.append(payload)
        response = self._responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return SimpleNamespace(content=response)


def test_sanitize_text_for_llm_removes_nulls_and_surrogates():
    raw = "hello\x00world\ud800!"

    sanitized = ai._sanitize_text_for_llm(raw)

    assert sanitized == "helloworld!"


def test_invoke_chain_retries_after_invalid_json_body_error():
    chain = _FakeChain(
        [
            Exception("Error code: 400 - We could not parse the JSON body of your request."),
            "final summary",
        ]
    )

    content = ai._invoke_chain(chain, "hello\x00world", "reduce summaries", "summary")

    assert content == "final summary"
    assert len(chain.calls) == 2
    assert chain.calls[0]["text"] == "helloworld"
    assert chain.calls[1]["text"] == "helloworld"


def _openai_metric(operation: str, result: str) -> str:
    from tests.metrics_helpers import sample_value

    return sample_value("satellite_ai_calls_total", provider="openai", operation=operation, result=result)


def test_invoke_chain_counts_success_under_operation():
    chain = _FakeChain(["ok"])

    ai._invoke_chain(chain, "hello", "sentiment scoring", "sentiment")

    assert _openai_metric("sentiment", "success") == "1"
    assert _openai_metric("sentiment", "failure") == "0"


def test_invoke_chain_counts_failure_and_reraises():
    chain = _FakeChain([RuntimeError("boom")])

    try:
        ai._invoke_chain(chain, "hello", "clean chunk 1/1", "clean")
    except RuntimeError:
        pass
    else:
        raise AssertionError("expected RuntimeError")

    assert _openai_metric("clean", "failure") == "1"


def test_invoke_chain_counts_one_success_after_json_retry():
    chain = _FakeChain([Exception("We could not parse the JSON body of your request."), "ok"])

    ai._invoke_chain(chain, "hello", "reduce summaries", "summary")

    assert _openai_metric("summary", "success") == "1"
    assert _openai_metric("summary", "failure") == "0"


@pytest.mark.parametrize("override", [None, "SATELLITE_AI_MODEL", "SATELLITE_SUMMARY_MODEL"])
def test_post_call_models(monkeypatch, override):
    calls = []
    replies = iter(["Ciao", "Saluto", "Saluto", "8"])

    def fake_client(**options):
        def invoke(prompt):
            calls.append(options)
            return SimpleNamespace(content=next(replies))
        return invoke

    monkeypatch.delenv("SATELLITE_AI_MODEL", raising=False)
    monkeypatch.delenv("SATELLITE_SUMMARY_MODEL", raising=False)
    if override:
        monkeypatch.setenv(override, "gpt-4.1-mini")
    monkeypatch.setattr(ai, "ChatOpenAI", fake_client)
    assert ai.generate_clean_summary_sentiment("Ciao") == ("Ciao", "Saluto", 8)
    general = {"model": "gpt-6-luna", "reasoning_effort": "none"}
    summary = {"model": "gpt-6.1-terra", "reasoning_effort": "none"}
    if override == "SATELLITE_AI_MODEL":
        general = {"model": "gpt-4.1-mini", "temperature": 0.2}
    elif override == "SATELLITE_SUMMARY_MODEL":
        summary = {"model": "gpt-4.1-mini", "temperature": 0.2}
    assert calls == [general, summary, summary, general]


@pytest.mark.parametrize("model", ["o3-mini", "gpt-6-sol", "custom-model"])
def test_other_overrides_keep_provider_defaults(monkeypatch, model):
    monkeypatch.setattr(ai, "ChatOpenAI", lambda **options: options)
    assert ai._llm(model) == {"model": model}
