# Hermes adoption investigation (in progress)

Inspected the current public Hermes source and documentation on 2026-12-16. These are architectural observations, not copied implementation code. Hermes is MIT licensed; any future source copying requires its license notice.

- [Context engine](https://github.com/NousResearch/hermes-agent/blob/main/agent/context_engine.py): optional pluggable engines select context, compact it, expose tools and perform deterministic old-result pruning.
- [Context compressor](https://github.com/NousResearch/hermes-agent/blob/main/agent/context_compressor.py): prunes before summarization and preserves pending tool rounds; [compression documentation](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/developer-guide/context-compression-and-caching.md) describes recovery and boundaries.
- [Usage anchor](https://github.com/NousResearch/hermes-agent/blob/main/agent/usage_anchor.py): anchors an estimate to provider usage and checks transcript identity. Serrah's character-ratio calibration is not equivalent.
- [Prompt caching](https://github.com/NousResearch/hermes-agent/blob/main/agent/prompt_caching.py): provider-specific cache lifecycle exists; equivalent coverage in Serrah is unverified.
- [Progressive disclosure](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/tool-search.md): opt-in tool search respects the session's enabled toolsets. Serrah already has its own router and discovery.
- [Session search](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/reference/tools-reference.md): local SQLite FTS5 search supports retrieval and navigation. Serrah's snippet search is not equivalent to complete historical retrieval.
- [Auxiliary compression fallback](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/fallback-providers.md): Hermes supports auxiliary model configuration and a fallback. Serrah compatibility and accounting remain to be evaluated.

Memory implementation and compaction failure recovery still require closer source-level inspection. This document does not claim feature parity.
