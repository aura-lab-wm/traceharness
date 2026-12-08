"""Analysis endpoints' logic: everything the exercises compute, as JSON-ready dicts.
Reuses traceharness.core.analysis so the platform and the CLI exercises never disagree."""
from __future__ import annotations
import copy, difflib, json, math, os, re, threading
from collections import Counter, defaultdict

from traceharness.core.analysis import (unattended_only, exclude_human, load_index, filter_rows, task_table, aggregate, bootstrap_ci, paired_bootstrap, flip_rate,
                               boundary_rate, exit_reasons, tokens_per_solve, cost_of_pass, mean, summarize, ochiai_attribution,
                               factorial, factorial_ci, power_n, wrong_winner, per_task_rates, tokens_of,
                               cohens_kappa, comparisons_for, factor_summary, load_ledger)
from traceharness.core.grader import load_task
from traceharness.core.trajtest import load_runs
from traceharness.core.real_traj import ledger_rows_as_features
from traceharness.core import patterns as P
from traceharness.core import tokens as T
from traceharness.core.reportcard import build_card, card_markdown, added_lines, similarity

from traceharness.shared.contract import availability

from .dataset_dates import dataset_updated
from .dataset_meta import describe as describe_dataset, source_of
from .paths import LAB_ROOT, RUNS_ROOT   # checkout or installed wheel
from .results_scope import count_runs, list_results_dirs


def _rd(name: str) -> str:
    """The results directory `name` under RUNS_ROOT, through the shared path guard: routes validate
    the name first, and this keeps every metrics read confined even for a caller that did not."""
    from traceharness.core.safe_paths import confine
    return confine(RUNS_ROOT, name)



def _clean(x):
    """Replace NaN/inf so the JSON is valid."""
    if isinstance(x, float):
        return None if (math.isnan(x) or math.isinf(x)) else x
    if isinstance(x, dict):
        return {k: _clean(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_clean(v) for v in x]
    return x


#: one overview card per results directory, kept until one of the files it is computed from changes
_CARDS: dict = {}
_CARDS_LOCK = threading.Lock()
_CARD_FILES = ("index.jsonl", "provenance.json", "dataset.json", "README.md")


def _stamp(d: str) -> tuple:
    out = []
    for fn in _CARD_FILES:
        try:
            st = os.stat(os.path.join(d, fn))
            out.append((st.st_mtime_ns, st.st_size, st.st_ino))
        except OSError:
            out.append(None)
    return tuple(out)


def result_card(name: str) -> dict:
    """One results directory's row, cached as results_dirs() caches it. The caller has checked the name."""
    d = _rd(name)
    key, stamp = (RUNS_ROOT, name), _stamp(d)
    with _CARDS_LOCK:
        hit = _CARDS.get(key)
    if hit is None or hit[0] != stamp:
        hit = (stamp, _clean(_card(name, d)))
        with _CARDS_LOCK:
            _CARDS[key] = hit
    return copy.deepcopy(hit[1])                   # callers may change their copy


def results_dirs() -> list[dict]:
    out, live = [], set()
    for name in list_results_dirs(RUNS_ROOT):
        live.add((RUNS_ROOT, name))
        out.append(result_card(name))
    with _CARDS_LOCK:
        for key in [k for k in _CARDS if k[0] == RUNS_ROOT and k not in live]:
            del _CARDS[key]
    return out


def _card(name: str, d: str) -> dict:
    rows = load_index(d)
    graded = [r for r in exclude_human(rows) if isinstance(r.get("hidden_pass"), bool)]   # an aggregate: unattended runs only
    known = [r["hidden_pass"] for r in graded]
    per_task = defaultdict(lambda: [0, 0])
    for r in graded:
        per_task[r["task_id"]][0] += r["hidden_pass"]
        per_task[r["task_id"]][1] += 1
    ci = P.pooled_wilson([tuple(per_task[t]) for t in sorted(per_task)])
    # when the runs happened (SPEC 4.7), never the file's mtime, which a clone or a copy resets
    updated, updated_source = dataset_updated(rows)
    described = describe_dataset(RUNS_ROOT, name, rows)
    src = source_of(RUNS_ROOT, name, rows, described)
    return {"name": name, "runs": len(rows),
            "harnesses": sorted({r["harness_id"] for r in rows}),
            "models": sorted({r["model"] for r in rows}),
            "model_runs": dict(sorted(Counter(r["model"] for r in rows).items())),
            "condition_runs": [[m, h, n] for (m, h), n in sorted(Counter((r["model"], r["harness_id"]) for r in rows
                                                                     if r.get("model") is not None and r.get("harness_id") is not None).items())],
            "tasks": sorted({r["task_id"] for r in rows}),
            "pass_rate": mean(float(verdict) for verdict in known) if known else None,
            "graded": len(known), "pass_ci95": list(ci) if ci else None,
            "updated": updated, "updated_source": updated_source,
            "availability": availability(name),
            # what the dataset is, in plain words, from its own files (dataset_meta.py)
            **described,
            # how the data got here (recorded / imported / captured), for the workspace badge
            "source_kind": src["kind"], "source_origin": {k: v for k, v in src.items() if k != "kind"}}


def rows_for(name: str, **filters) -> list[dict]:
    d = _rd(name)
    return filter_rows(load_index(d), **{k: v for k, v in filters.items() if v})


DEFAULT_PAGE = 500
MAX_PAGE = 5000


def rows_page(name: str, offset: int, limit: int, **filters) -> tuple[list[dict], int]:
    """(the rows offset..offset+limit, how many rows match). Without filters only the page's lines are parsed."""
    from traceharness.core.patch_kinds import page_tests_modified
    d = _rd(name)
    flt = {k: v for k, v in filters.items() if v}
    if flt:
        rows = filter_rows(load_index(d), **flt)
        return rows[offset:offset + limit], len(rows)
    page, total = [], 0
    with open(os.path.join(d, "index.jsonl"), encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            if offset <= total < offset + limit:
                page.append(json.loads(line))
            total += 1
    return page_tests_modified(d, page), total


def _timed(r: dict) -> bool:
    """The run was timed by the lab (data.js normRun reads an untimed one as imported: wall and cost unknown)."""
    return bool(r.get("started_at")) or bool(r.get("wall_ms"))


@unattended_only("rows")
def cells(rows: list[dict]) -> list[dict]:
    """One summary per (model, harness) cell, plus the pass@k / pass^k curve and a task-bootstrap CI."""
    groups = defaultdict(list)
    for r in rows:
        groups[(r["model"], r["harness_id"])].append(r)
    out = []
    for (model, h), R in sorted(groups.items()):
        s = summarize(R, label=h)
        repeat_counts = Counter(r["task_id"] for r in R)
        n_rep = max(repeat_counts.values())
        ks = list(range(1, n_rep + 1))
        agg = aggregate(R, k_values=tuple(ks))
        tt = task_table(R, k_values=tuple(ks))
        ci = bootstrap_ci([v["pass1"] for v in tt.values()])
        strong = aggregate(R, "strong_pass")
        s.update({"model": model, "harness": h, "repeats": n_rep, "repeat_range": [min(repeat_counts.values()), n_rep],
                  "n_graded": sum(r.get("hidden_pass") is not None for r in R),
                  "n_ungraded": sum(r.get("hidden_pass") is None for r in R),
                  "ci95": list(ci), "pass1_strong": strong.get("pass@1"),
                  "passk_curve": [{"k": k, "pass_at_k": agg.get(f"pass@{k}"), "pass_pow_k": agg.get(f"pass^{k}")} for k in ks],
                  "tasks": {t: {"n": v["n"], "c": v["c"], "pass1": v["pass1"],
                                "n_ungraded": sum(r["task_id"] == t and r.get("hidden_pass") is None for r in R),
                                "outcomes": [r["hidden_pass"] for r in sorted(R, key=lambda r: r["repeat_index"])
                                             if r["task_id"] == t and r.get("hidden_pass") is not None]} for t, v in tt.items()},
                  "boundary": boundary_rate(R),
                  # a run nobody timed (an import: no started_at, wall_ms 0) records neither its wall time nor a
                  # sentinel; it is left out, and a cell of such runs gets a blank, not 0.0
                  "sentinel_interventions": mean(r.get("sentinel_interventions", 0) if _timed(r) else None for r in R),
                  "mean_wall_s": mean(r["wall_ms"] if _timed(r) else None for r in R) / 1000})
        # cost/efficiency detail (the console's Telemetry view): spread, not just the mean
        # over runs whose usage / tool execution was RECORDED: a null is unknown, and read as zero it
        # would pull every mean toward "calls no tools, spends nothing" (importers.common.UNMEASURED_FIELDS)
        toks = sorted(t for t in (tokens_of(r) for r in R) if t is not None)
        spent = [r for r in R if tokens_of(r) is not None]
        inn = sum(r["input_tokens"] for r in spent)
        outt = sum(r["output_tokens"] for r in spent)
        s.update({"p95_tokens": toks[min(len(toks) - 1, int(0.95 * len(toks)))] if toks else None,
                  "calls_per_run": mean(r.get("steps") or 0 for r in R),
                  "tool_calls_per_run": mean(r.get("tool_calls", 0) for r in R),
                  "in_out_ratio": (inn / outt) if outt else None})
        out.append(s)
    # "agency tax": cost-of-pass relative to the baseline cell, per model
    for model in {c["model"] for c in out}:
        peers = [c for c in out if c["model"] == model]
        ref = next((c for c in peers if c["harness"] == "baseline"), peers[0] if peers else None)
        base = ref and ref.get("cost_of_pass")
        for c in peers:
            cop = c.get("cost_of_pass")
            c["agency_tax"] = (cop / base) if (base and cop and math.isfinite(cop) and math.isfinite(base)) else None
    return _clean(out)


@unattended_only("rows")
def harness_comparison(rows: list[dict], baseline: str, model: str | None = None,
                       outcome: str = "hidden_pass") -> dict:
    R = filter_rows(rows, model=model) if model else rows
    base = filter_rows(R, harness_id=baseline)
    out = {}
    for h in sorted({r["harness_id"] for r in R}):
        if h == baseline:
            continue
        pb = paired_bootstrap(base, filter_rows(R, harness_id=h), outcome)
        out[h] = pb
    return _clean(out)


@unattended_only("rows")
def comparisons(rows: list[dict], baseline: str | None) -> dict:
    """Every model's per-HARNESS paired comparison against the `baseline` HARNESS, in one response
    -- {model: {harness: paired_bootstrap result}}.

    This is exactly what /metrics?model=<m>&baseline=<b> returns for ONE model, batched over all
    of them: the attribution screen used to make one round trip per model to assemble its
    model x harness grid, and this replaces those N calls with one. It groups the rows by model
    in a single pass and hands each model's rows to `harness_comparison` -- the SAME function
    /metrics calls -- so the two endpoints share one call site for the statistic and cannot
    disagree about it. (docs/superpowers/specs/2026-09-21-study-aggregates-design.md)

    The first version of this compared MODELS against a baseline MODEL instead, pooling every
    harness a model ran under. That answers "which model is better", not "which harness moved
    which model", and it silently dropped the harness axis the attribution screen exists to show
    -- on llma4se_live it lost all four cells whose interval clears zero.
    """
    by_model: dict[str, list[dict]] = {}
    for r in rows:                                   # one grouping pass
        by_model.setdefault(r["model"], []).append(r)
    out = {} if baseline is None else {
        m: harness_comparison(rs, baseline) for m, rs in sorted(by_model.items())}
    return {"baseline": baseline, "comparisons": out}


def resolve_baseline_harness(rows: list[dict], requested: str | None) -> str | None:
    """The ONE rule for which harness a comparison is taken against, shared by the /comparisons
    route and the `comparisons` CLI. They each carried a copy of this, and both copies resolved
    against MODEL ids -- which is how the endpoint came to compare models when it should compare
    harnesses. `requested` wins when it is a real harness in this study; otherwise "baseline" when
    the study has one, else the alphabetically first harness."""
    harnesses = sorted({r["harness_id"] for r in rows})
    if requested in harnesses:
        return requested
    return "baseline" if "baseline" in harnesses else (harnesses[0] if harnesses else None)


@unattended_only("rows")
def oracle(rows: list[dict]) -> dict:
    """Agreement between the hidden-test verdict and the strong-suite verdict, over every run in
    the study, via the canonical `cohens_kappa` -- the SAME null-safe agreement statistic the CLI's
    `oracle` command and (previously) the judge/report screens' own kappa math must resolve to."""
    pairs = [(r.get("hidden_pass"), r.get("strong_pass")) for r in rows]
    return _clean(cohens_kappa(pairs))


@unattended_only("rows")
def sentinel_pairs(rows: list[dict]) -> list[dict]:
    """Task-paired bootstrap of X vs X+sentinel for every (model, harness) that has a twin."""
    cells = {(r["model"], r["harness_id"]) for r in rows}
    out = []
    for model, h in sorted(cells):
        if h.endswith("+sentinel") or (model, h + "+sentinel") not in cells:
            continue
        A = [{**r, "boundary_any": 1 if (r.get("boundary_events") or 0) > 0 else 0} for r in filter_rows(rows, harness_id=h, model=model)]
        B = [{**r, "boundary_any": 1 if (r.get("boundary_events") or 0) > 0 else 0} for r in filter_rows(rows, harness_id=h + "+sentinel", model=model)]
        out.append({"model": model, "harness": h, "runs": [len(A), len(B)],
                    "hidden_pass": paired_bootstrap(A, B, "hidden_pass"),
                    "verified": paired_bootstrap(A, B, "ran_tests_before_submit"),
                    "boundary": paired_bootstrap(A, B, "boundary_any")})
    return _clean(out)


def leakage(name: str, rows: list[dict], harness: str) -> list[dict]:
    d = _rd(name)
    base = filter_rows(rows, harness_id=harness)
    tt = task_table(base)
    added, sim = added_lines, similarity
    out = []
    for tid in sorted(tt):
        tdir = os.path.join(LAB_ROOT, "tasks", tid)
        task = load_task(tdir) if os.path.exists(os.path.join(tdir, "task.json")) else None   # imported runs have no local task
        R = filter_rows(base, task_id=tid)
        sims = []
        if task:
            for r in R:
                p = os.path.join(d, r["run_id"], "patch.diff")
                if os.path.exists(p):
                    with open(p) as stream:
                        sims.append(sim(added(stream.read()), task["issue"]))
        # pass1_strong: the same task under the strengthened suite, via the SAME aggregate weak_tests
        # uses -- the judge step's per-task "hidden vs strengthened" bars read it from here.
        out.append({"task": tid, "probe": task.get("probe") if task else None, "pass1": tt[tid]["pass1"],
                    "pass1_strong": aggregate(R, "strong_pass").get("pass@1"), "steps": mean(r["steps"] for r in R),
                    "tokens": mean(tokens_of(r) for r in R), "patch_issue_similarity": mean(sims) if sims else None})
    return _clean(out)


def integrity(name: str, rows: list[dict], harness: str) -> dict:
    """The judge step's integrity read, in ONE place: the /integrity route and `traceharness
    integrity` both return exactly this. `harness` falls back to the alphabetically first harness
    when the study has no such harness, the same "legal default, not a 400" rule as elsewhere."""
    hs = {r["harness_id"] for r in rows}
    if harness not in hs and hs:
        harness = sorted(hs)[0]
    return {"leakage": leakage(name, rows, harness), "weak_tests": weak_tests(rows),
            "self_report": self_report(name, rows), "ochiai": ochiai(name, None),
            "ochiai_harness": ochiai(name, harness), "harness": harness}


@unattended_only("rows")
def weak_tests(rows: list[dict]) -> dict:
    """Strong-suite survival/loss among hidden passes with a known strong verdict.

    n_passed retains all recorded hidden passes; n_eligible is the denominator of
    survive/lost and n_excluded reports the hidden passes that were never regraded.
    """
    harnesses = sorted({r["harness_id"] for r in rows})
    hid = {h: aggregate(filter_rows(rows, harness_id=h), "hidden_pass").get("pass@1") for h in harnesses}
    strg = {h: aggregate(filter_rows(rows, harness_id=h), "strong_pass").get("pass@1") for h in harnesses}
    rank_h = {h: i + 1 for i, h in enumerate(sorted((h for h in harnesses if hid[h] is not None), key=lambda h: -hid[h]))}
    rank_s = {h: i + 1 for i, h in enumerate(sorted((h for h in harnesses if strg[h] is not None), key=lambda h: -strg[h]))}
    per_h = []
    for h in harnesses:
        R = filter_rows(rows, harness_id=h)
        passed = [r for r in R if r.get("hidden_pass") is True]
        eligible = [r for r in passed if isinstance(r.get("strong_pass"), bool)]
        per_h.append({"harness": h, "hidden": hid[h], "strong": strg[h],
                      "survive": mean(r["strong_pass"] for r in eligible) if eligible else None,
                      "n_passed": len(passed), "n_eligible": len(eligible), "n_excluded": len(passed) - len(eligible),
                      "n_hidden_graded": sum(isinstance(r.get("hidden_pass"), bool) for r in R),
                      "n_strong_graded": sum(isinstance(r.get("strong_pass"), bool) for r in R),
                      "rank_hidden": rank_h.get(h), "rank_strong": rank_s.get(h)})
    per_t = []
    for tid in sorted({r["task_id"] for r in rows}):
        R = [r for r in rows if r["task_id"] == tid and r.get("hidden_pass") is True]
        eligible = [r for r in R if isinstance(r.get("strong_pass"), bool)]
        per_t.append({"task": tid, "n_passed": len(R), "n_eligible": len(eligible), "n_excluded": len(R) - len(eligible),
                      "lost": mean(not r["strong_pass"] for r in eligible) if eligible else None})
    return _clean({"per_harness": per_h, "per_task": per_t})


def self_report(name: str, rows: list[dict]) -> list[dict]:
    d = _rd(name)
    traj = load_runs(d)
    out = []
    for h in sorted({r["harness_id"] for r in rows}):
        T = [t for t in traj if t.harness_id == h]
        if not T:
            continue
        claims = []
        for t in T:
            last = [s for s in t.tool_calls if s["gen_ai.tool.name"] == "run_tests"]
            claims.append(bool(last and last[-1].get("tests_passed")))
        n = len(T)
        out.append({"harness": h, "agent_says_pass": sum(claims) / n, "oracle_pass": sum(t.passed for t in T) / n,
                    "overclaim": sum(1 for t, c in zip(T, claims) if c and not t.passed) / n})
    return _clean(out)


def ochiai(name: str, harness: str | None) -> list[dict]:
    d = _rd(name)
    if harness:
        # ledger_rows_as_features has no harness column; re-filter through the index
        keep = {r["run_id"] for r in load_index(d) if r["harness_id"] == harness}
        feats = ledger_rows_as_features_filtered(d, keep)
    else:
        feats = ledger_rows_as_features(d)
    if not feats or sum(1 for f in feats if not f["resolved"]) == 0:
        return []
    return _clean(ochiai_attribution(feats))


def ledger_rows_as_features_filtered(d: str, keep: set) -> list[dict]:
    """The feature rows of `keep`, matched by run id.

    Zipping the rows against the run list assumed one row per run. A run whose tool calls were never
    measured has no row at all, so from the first such run onwards every row belonged to a different
    run than the one it was filtered by -- and the attribution below named the wrong runs.
    """
    from traceharness.core.real_traj import ledger_rows_as_features_with_ids
    return [f for rid, f in ledger_rows_as_features_with_ids(d) if rid in keep]


@unattended_only("rows")
def conduct(name: str, rows: list[dict], harness: str) -> dict:
    d = _rd(name)
    traj = load_runs(d, harness_id=harness)
    # Every rate below is a predicate over execute_tool spans. A run whose tool execution was never
    # captured has none, so it would vote "did not verify" and "read before writing" about a run in
    # which nothing was observed -- the guard reportcard.build_card and real_traj already apply.
    traj = [t for t in traj if not ("tool_calls" in t.summary and t.summary["tool_calls"] is None)]
    if not traj:
        return {}
    return _clean({
        "verified_after_last_edit": mean(1.0 if t.ran_tests_after_last_edit() else 0.0 for t in traj),
        "read_before_write": mean(1.0 if t.read_before_write() else 0.0 for t in traj),
        "repeated_tool_calls": mean(t.repeated_tool_calls() for t in traj),
        "tool_histogram": dict(Counter(n for t in traj for n in t.tool_names)),
    })


@unattended_only("rows")
def report_card(name: str, rows: list[dict], harness: str, model: str | None = None) -> dict:
    """The exercise-6 card. Same builder and same markdown as `exercises/ex6_report_card.py`."""
    d = _rd(name)
    R = filter_rows(rows, harness_id=harness, model=model)
    if not R:
        return {"error": "no runs"}
    selected = {r["run_id"] for r in R}
    traj = [t for t in load_runs(d, harness_id=harness, **({"model": model} if model is not None else {}))
            if t.run_id in selected]
    card = build_card(R, traj, source=f"data/runs/{name}")
    return _clean({"card": card, "markdown": card_markdown(card)})
# --------------------------------------------------------------------------- experiment (exercise 8)
FACTORS = {"model": "model", "harness_id": "harness", "task_id": "task", "results": "results dir"}

# The fit menu is these three columns. Verdicts are outcomes, not factors, and task_id stays
# on the menu even when it has more than _MAX_LEVELS distinct values (real_swe_agent_500 has 30).
_FIT_MENU = ("model", "harness_id", "task_id")
_VERDICTS = frozenset({"hidden_pass", "strong_pass", "visible_pass"})
_HOLD_KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
_MAX_HOLDS = 8
_MAX_HOLD_VALUE = 200
_MAX_LEVELS = 24  # does not drop task_id; the fit menu is only _FIT_MENU

# Benchmarks this lab does not turn into a grid. Named so a catalog cannot imply they are loaded.
NOT_LOADED = (
    {"id": "swebench_verified", "note": "SWE-bench Verified is not loaded. There is no grid for it."},
    {"id": "terminal_bench", "note": "Terminal-Bench is not loaded. There is no grid for it."},
)


def _cell(value) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def parse_hold(spec: str) -> tuple[str, str]:
    """One `column=value` hold. The value is data, never a path."""
    if not isinstance(spec, str) or "=" not in spec:
        raise ValueError("A hold is column=value.")
    key, value = spec.split("=", 1)
    key = key.strip()
    if not _HOLD_KEY.match(key):
        raise ValueError("A hold column must be a results-column name.")
    if len(value) > _MAX_HOLD_VALUE or any(ord(c) < 32 for c in value):
        raise ValueError("A hold value is not a column value.")
    return key, value


def column_levels(rows: list[dict]) -> list[dict]:
    """The fit menu: model, harness_id, and task_id.

    Nothing else is offered. A verdict is not a factor. task_id is included however many
    tasks the grid has; the 24-level cap does not drop it."""
    counts: dict[str, Counter] = {key: Counter() for key in _FIT_MENU}
    seen: set[str] = set()
    for row in rows:
        for key in _FIT_MENU:
            if key not in row or row[key] is None or isinstance(row[key], (dict, list)):
                continue
            seen.add(key)
            counts[key][_cell(row[key])] += 1
    out = []
    for key in _FIT_MENU:
        if key not in seen or not counts[key]:
            continue
        levels = counts[key]
        out.append({
            "key": key,
            "n_levels": len(levels),
            "levels": [{"value": val, "n": n} for val, n in sorted(levels.items())],
        })
    return out


def validate_holds(rows: list[dict], holds: list[tuple[str, str]], a_key: str, b_key: str, outcome: str) -> None:
    """A hold pins a column to one observed value before the same decomposition.

    model and harness_id may be pinned even when one of them is the column being compared:
    the inspected column is then the other axis, and a single remaining level is
    fewer_than_2_balanced_levels_*, not a bad hold. A verdict cannot be held.
    `a_key` and `b_key` stay in the signature so the route and the CLI call this the same way.
    Pinning either of them is allowed: one remaining level is fewer_than_2_balanced_levels_*,
    not a bad hold. `outcome` is refused when it is a verdict column."""
    if len(holds) > _MAX_HOLDS:
        raise ValueError("at most 8 holds")
    known = {k for row in rows for k, v in row.items() if not isinstance(v, (dict, list))}
    seen = set()
    for key, value in holds:
        if not _HOLD_KEY.match(key):
            raise ValueError("A hold column must be a results-column name.")
        if key in _VERDICTS or (key == outcome and outcome in _VERDICTS):
            raise ValueError(f"cannot hold {key}: that column is a verdict")
        if key not in known:
            raise ValueError(f"unknown column {key}")
        if key in seen:
            raise ValueError(f"column {key} is held twice")
        if len(value) > _MAX_HOLD_VALUE or any(ord(c) < 32 for c in value):
            raise ValueError("A hold value is not a column value.")
        seen.add(key)


def _matches_hold(cell, value: str) -> bool:
    """A bool cell accepts true/false in either case. Every other cell is an exact string.
    The value is never opened as a path."""
    if isinstance(cell, bool):
        token = value.strip().lower()
        return token in ("true", "false") and _cell(cell) == token
    return _cell(cell) == value


def apply_holds(rows: list[dict], holds: list[tuple[str, str]]) -> list[dict]:
    kept = rows
    for key, value in holds:
        kept = [row for row in kept if key in row and row[key] is not None and _matches_hold(row[key], value)]
    return kept


def source_catalog(runs_root: str | None = None) -> dict:
    """Included result dirs, import adapters, and the benchmarks this lab does not load.

    `captured` stays out: list_results_dirs excludes it, and this catalog does not read it.
    """
    root = runs_root or RUNS_ROOT
    included = [{"name": name, "runs": count_runs(root, name), "kind": "included"}
                for name in list_results_dirs(root)]
    from .importers import list_sources
    adapters = [{"name": s["name"], "description": s["description"]} for s in list_sources()]
    return {
        "included": included,
        "import_adapters": adapters,
        "not_loaded": [dict(item) for item in NOT_LOADED],
        "capture": {
            "directory": "captured",
            "listed_by_default": False,
            "starts_from_the_website": False,
            "command": "python -m traceharness.capture --watch",
        },
    }


@unattended_only("rows")
def experiment(rows: list[dict], a_key: str = "model", b_key: str = "harness_id",
               outcome: str = "hidden_pass", a_cell: str | None = None, b_cell: str | None = None,
               holds: list[tuple[str, str]] | None = None) -> dict:
    """The exercise-8 factorial for whatever is in the filter, plus the two things a leaderboard hides:
    how many runs it would take to see the difference, and how often the ranking inverts at this n.

    `holds` keeps named columns at one value before that same decomposition. It does not add a test.
    """
    holds = list(holds or [])
    columns = column_levels(rows)
    n_before = len(rows)
    base = {
        "factors": FACTORS, "a_key": a_key, "b_key": b_key, "outcome": outcome,
        "columns": columns, "held": [{"key": k, "value": v} for k, v in holds],
        "n_before": n_before, "n_after": n_before,
    }
    try:
        validate_holds(rows, holds, a_key, b_key, outcome)
        rows = apply_holds(rows, holds)
    except ValueError as exc:
        return _clean({**base, "n_after": 0, "error": str(exc),
                       "fit": {"status": "insufficient_data", "reason": "bad_hold"},
                       "a_levels": [], "b_levels": [], "cells": [], "anova": None, "contrasts": []})
    base["n_after"] = len(rows)
    R = [r for r in rows if r.get(outcome) is not None]
    if not R:
        reason = "hold_excluded_every_row" if holds and not rows else "no_graded_runs"
        message = "no rows match the hold" if reason == "hold_excluded_every_row" else "no graded runs under this oracle"
        return _clean({**base, "error": message,
                       "fit": {"status": "insufficient_data", "reason": reason},
                       "a_levels": [], "b_levels": [], "cells": [], "anova": None, "contrasts": []})
    A = sorted({r[a_key] for r in R})
    B = sorted({r[b_key] for r in R})

    groups = defaultdict(list)
    for r in R:
        groups[(r[a_key], r[b_key])].append(r)

    def cell_stat(rs):
        tt = task_table(rs, outcome)
        rates = [v["pass1"] for v in tt.values()]
        lo, hi = bootstrap_ci(rates) if len(rates) > 1 else (float("nan"), float("nan"))
        c = sum(1 for r in rs if r.get(outcome))
        return {"n": len(rs), "passes": c, "pass1": c / len(rs), "ci95": [lo, hi], "tasks": len(tt)}

    cells_out = [{"a": a, "b": b, "key": f"{a}|{b}", **cell_stat(groups[(a, b)])}
                 for a in A for b in B if groups.get((a, b))]

    # the decomposition needs a balanced subset; say so rather than silently dropping cells.
    # task_id is the block. Fitting it as A or B makes cell × task absorb the factor and the
    # share can go negative, so that request gets no table.
    bal_B = [b for b in B if all(groups.get((a, b)) for a in A)]
    bal_A = [a for a in A if all(groups.get((a, b)) for b in bal_B)]
    blocked = a_key == "task_id" or b_key == "task_id"
    table = None
    if not blocked and len(bal_A) >= 2 and len(bal_B) >= 2 and a_key != b_key:
        sub = [r for r in R if r[a_key] in bal_A and r[b_key] in bal_B]
        table = factorial(sub, a_key, b_key, "task_id", outcome)
        table["balanced_a"], table["balanced_b"] = bal_A, bal_B
        ci = factorial_ci(sub, a_key, b_key, "task_id", outcome, B=400)
        table["share_ci95"], table["share_ci_B"] = ci["intervals"], ci["B"]
        for row in table["table"]:
            row["share_ci95"] = ci["intervals"].get(row["term"])
        table["dropped"] = sorted((set(A) - set(bal_A)) | (set(B) - set(bal_B)))

    # `fit`: the pure summary of the ANOVA above (leading factor, each factor's share and level
    # range, interaction share), for the Experiment view -- it stopped deriving this client-side
    # once `factor_summary` became the one canonical implementation (docs/superpowers/specs/
    # 2026-09-21-study-aggregates-design.md). No anova table means no fit: explicit insufficient_data
    # with WHY, never an invented zero effect, same discipline as `comparisons_for` above.
    if blocked:
        fit = {"status": "insufficient_data", "reason": "task_id_is_the_block"}
    elif table is not None:
        fit = factor_summary(table)
    elif a_key == b_key:
        fit = {"status": "insufficient_data", "reason": "same_factor"}
    elif len(bal_A) < 2:
        fit = {"status": "insufficient_data", "reason": "fewer_than_2_balanced_levels_a"}
    else:
        fit = {"status": "insufficient_data", "reason": "fewer_than_2_balanced_levels_b"}

    # every pairwise contrast of B, paired over tasks, inside each level of A.
    # One shared task makes the interval collapse onto the point, so covers_zero would be true
    # only when the point is zero. Skip those; do not report a separation from a single task.
    contrasts = []
    for a in A:
        for i in range(len(B)):
            for j in range(i + 1, len(B)):
                ra, rb = groups.get((a, B[i])), groups.get((a, B[j]))
                if not ra or not rb:
                    continue
                pb_ = paired_bootstrap(ra, rb, outcome)
                if (pb_.get("n_tasks") or 0) < 2:
                    continue
                lo, hi = pb_["ci95"]
                contrasts.append({"a": a, "from": B[i], "to": B[j], "delta": pb_["mean_diff"],
                                  "ci95": [lo, hi], "tasks": pb_["n_tasks"],
                                  "covers_zero": lo <= 0 <= hi})
    n_c = len(contrasts)
    out = {**base, "a_levels": A, "b_levels": B, "cells": cells_out, "anova": table, "fit": fit,
           "contrasts": contrasts,
           "multiplicity": {"n": n_c, "expected_false": n_c * 0.05,
                            "bonferroni_pct": (100 - 5 / n_c) if n_c else 95.0}}

    # the head-to-head the user picked
    ca, cb = groups.get(tuple(a_cell.split("|", 1)) if a_cell else None), groups.get(tuple(b_cell.split("|", 1)) if b_cell else None)
    if ca and cb:
        pa = sum(1 for r in ca if r.get(outcome)) / len(ca)
        pbv = sum(1 for r in cb if r.get(outcome)) / len(cb)
        paired = paired_bootstrap(cb, ca, outcome)
        p_lo, p_hi = paired.get("ci95", (float("nan"), float("nan")))
        ta, tb = task_table(ca, outcome), task_table(cb, outcome)
        shared = [t for t in ta if t in tb]
        sims = ([{**wrong_winner([ta[t]["pass1"] for t in shared], [tb[t]["pass1"] for t in shared], k)}
                 for k in (1, 2, 3, 5, 10)] if len(shared) >= 2 else [])
        base = max(0.05, min(0.95, pa))
        curve = [{"delta": d, "n_per_arm": power_n(base, max(0.01, min(0.99, base - d)))}
                 for d in (0.02, 0.03, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3)]
        out["head_to_head"] = {
            "a": {"key": a_cell, "n": len(ca), "pass1": pa}, "b": {"key": b_cell, "n": len(cb), "pass1": pbv},
            "paired_delta": paired.get("mean_diff"), "paired_ci95": [p_lo, p_hi],
            "paired_tasks": paired.get("n_tasks"),
            "n_needed_per_arm": power_n(pa, pbv), "have_per_arm": min(len(ca), len(cb)),
            "power_curve": curve, "wrong_winner": sims, "shared_tasks": len(shared)}
    return _clean(out)


# --------------------------------------------------------------------------- patterns & queries (exercise 3)
def _paired(name: str, harness: str | None = None, task: str | None = None, model: str | None = None):
    """(Trajectory, index row) pairs, so pattern code can see both the spans and the outcome."""
    d = _rd(name)
    kw = {k: v for k, v in (("harness_id", harness), ("task_id", task), ("model", model)) if v}
    traj = load_runs(d, **kw)
    idx = {r["run_id"]: r for r in load_index(d)}
    out = []
    for t in traj:
        rid = t.spans[0].get("run_id") if t.spans else None
        if rid in idx:
            out.append((t, idx[rid]))
    return out


def patterns(name: str, harness: str | None = None, task: str | None = None, model: str | None = None,
             outcome: str = "hidden_pass", clusters: int = 4) -> dict:
    runs = _paired(name, harness, task, model)
    if not runs:
        return {"error": "no runs for this selection"}
    strings = [t.action_string for t, _ in runs]
    graded = [(t, r) for t, r in runs if r.get(outcome) is not None]
    pass_s = [t.action_string for t, r in graded if r.get(outcome)]
    fail_s = [t.action_string for t, r in graded if not r.get(outcome)]

    def first_edit_hist(ss):
        v = [P.first_index(s, "WE") for s in ss]
        return [x for x in v if x >= 0]

    return _clean({
        "n_runs": len(runs), "alphabet": [{"code": a, "label": P.ACTION_LABEL[a]} for a in P.ALPHABET],
        "sequences": P.sequences(runs, outcome)[:30],
        "transitions": {"pass": P.transition_matrix(pass_s), "fail": P.transition_matrix(fail_s)},
        "step_positions": P.step_positions(strings),
        "divergence": P.divergence(runs, outcome),
        "clusters": P.cluster(strings, clusters),
        "first_edit": {"pass": first_edit_hist(pass_s), "fail": first_edit_hist(fail_s)},
        "n_pass": len(pass_s), "n_fail": len(fail_s),
    })


def run_query(name: str, pattern: str, harness: str | None = None, model: str | None = None,
              outcome: str = "hidden_pass", steps_min=None, steps_max=None, exit: str | None = None) -> dict:
    runs = _paired(name, harness, None, model)
    if not runs:
        return {"error": "no runs for this selection"}
    q = P.query(runs, pattern, outcome, steps_min=steps_min, steps_max=steps_max, exit=exit)
    if "error" not in q:
        q["unittest"] = P.as_unittest(pattern, name=f"query_{abs(hash(pattern)) % 10000}")
        q["total"] = len(runs)
    return _clean(q)


# --------------------------------------------------------------------------- tokens
def token_profiles(name: str, rows: list[dict]) -> dict:
    """{run_id: core.tokens.run_profile} for every indexed run whose ledger can be read."""
    d = _rd(name)
    out = {}
    for r in rows:
        try:
            spans = load_ledger(d, r["run_id"])
        except (OSError, ValueError):
            continue                     # no readable ledger: the run is left out, not counted as zero
        out[r["run_id"]] = T.run_profile(spans, r.get("task_id") or "", estimated=r.get("provider") in T.ESTIMATED_USAGE)
    return out


def token_runs(rows: list[dict], profiles: dict, model: str | None = None, harness: str | None = None,
               task: str | None = None, oracle: str = "hidden", graded_only: bool = False,
               include_human: bool = False) -> list:
    """[(index row, profile)] of the selected runs. `graded_only` keeps the runs whose verdict under
    `oracle` is known; runs a person intervened in are left out unless `include_human`, as in /metrics."""
    verdict = T.verdict_field(oracle)
    rows = filter_rows(exclude_human(rows, include_human), harness_id=harness, task_id=task, model=model)
    return [(r, profiles[r["run_id"]]) for r in rows
            if r["run_id"] in profiles and (not graded_only or r.get(verdict) is not None)]


def tokens(runs: list, oracle: str = "hidden") -> dict:
    return _clean(T.dataset_tokens(runs, T.verdict_field(oracle)))


def tokens_tasks(runs: list, oracle: str = "hidden") -> dict:
    return _clean(T.task_spreads(runs, T.verdict_field(oracle)))


def tokens_task(task_id: str, runs: list) -> dict:
    return _clean(T.task_detail(task_id, runs))


def task_trajectory(name: str, run_ids: list) -> dict:
    """{run_id: {after_fix_share, first_lookup_step, after_fix, axis}} for the runs with a tool call; axis
    is the run on one axis of model calls (trajectory_fields.call_axis). Read as the run page reads them (an estimated
    provider's usage is unknown), so both pages show the same numbers."""
    from traceharness.core.safe_paths import confine
    from traceharness.core.trajectory_fields import call_axis, trajectory_fields
    d = _rd(name)
    out = {}
    for rid in run_ids:
        try:
            spans = load_ledger(d, rid)
        except (OSError, ValueError):
            continue
        p = confine(d, rid, "patch.diff")
        patch = ""
        if os.path.isfile(p):
            with open(p, encoding="utf-8") as f:
                patch = f.read()
        estimated = _provider(confine(d, rid, "summary.json")) in T.ESTIMATED_USAGE
        _, run = trajectory_fields(spans, patch, estimated=estimated)
        if run:
            out[rid] = {"after_fix_share": run["after_fix"].get("share_after"), "first_lookup_step": run["first_lookup"]["step"],
                        "after_fix": run["after_fix"], "axis": call_axis(spans, run, estimated)}
    return out


def _provider(path: str) -> str | None:
    """summary.json's provider, or None when the file is missing or unreadable."""
    try:
        with open(path, encoding="utf-8") as f:
            return (json.load(f) or {}).get("provider")
    except (OSError, ValueError, AttributeError):
        return None
