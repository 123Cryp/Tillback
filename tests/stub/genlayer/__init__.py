"""Offline stand-in for the parts of the GenVM v0.4 SDK that the court uses. Not a GenVM."""
import inspect as _inspect
import json as _json
import types as _t
from . import types, storage


class _Rollback(Exception):
    pass


class UserError(Exception):
    def __init__(self, data):
        super().__init__(data)
        self.data = data


class Return:
    def __init__(self, calldata):
        self.calldata = calldata


class Disagree(Exception):
    pass


world = _t.SimpleNamespace(pages={}, validator_pages=None, llm=None, validator_llm=None,
                           sent=[], values=[], rpc=None, validator_rpc=None, posts=[], status_name="status", role="leader", tamper=None, fetched=[], prompts=[], inside=False)


def _run_nondet(leader_fn, validator_fn, /):
    world.role, world.inside = "leader", True
    try:
        out = leader_fn()
        if world.tamper:
            out = world.tamper(out)
        world.role = "validator"
        ok = validator_fn(Return(out))
    finally:
        world.role, world.inside = "leader", False
    if not ok:
        raise Disagree()
    return out


def _render(url, *, mode="text", wait_after_loaded=None):
    pages = world.pages
    if world.role == "validator" and world.validator_pages is not None:
        pages = world.validator_pages
    world.fetched.append((world.role, url, mode))
    page = pages.get(url)
    if isinstance(page, dict):
        page = page.get(mode)
    if page is None:
        raise RuntimeError("WEBPAGE_LOAD_FAILED")
    return page


def _request(url, /, *, method, body=None, headers={}, sign=False):
    assert world.role in ("leader", "validator") and world.inside, "web access outside the nondeterministic block"
    world.posts.append((world.role, url, method, body))
    node = world.validator_rpc if world.role == "validator" and world.validator_rpc else world.rpc
    status, answer = node(url, _json.loads(body))
    return _t.SimpleNamespace(**{world.status_name: status}, headers={}, body=_json.dumps(answer).encode())


def _exec_prompt(prompt, *, response_format="text"):
    world.prompts.append((world.role, prompt))
    fn = world.validator_llm if world.role == "validator" and world.validator_llm else world.llm
    return fn(prompt)


vm = _t.SimpleNamespace(UserError=UserError, Return=Return, run_nondet=_run_nondet)
nondet = _t.SimpleNamespace(web=_t.SimpleNamespace(render=_render, request=_request), exec_prompt=_exec_prompt)
message = _t.SimpleNamespace(sender_address=None, value=0, raw={"datetime": "2026-12-27T12:00:00Z"})


class _Write:
    def __call__(self, fn):
        return fn

    def payable(self, fn):
        return fn


public = _t.SimpleNamespace(view=lambda fn: fn, write=_Write())


class _Contract:
    def __new__(cls, *a, **k):
        self = super().__new__(cls)
        for name, hint in cls.__annotations__.items():
            if hasattr(hint, "zero"):
                setattr(self, name, hint.zero())
        return self


contract = _t.SimpleNamespace(Contract=_Contract)


def _contract_interface(decl):
    # The live v0.4 SDK refuses to load an interface whose parameters are not positional-only.
    assert not world.inside
    for part in (decl.View, decl.Write):
        for name, fn in vars(part).items():
            if not name.startswith("_"):
                kinds = {p.kind for p in _inspect.signature(fn).parameters.values()}
                assert kinds <= {_inspect.Parameter.POSITIONAL_ONLY}, name
    write_names = {n for n in vars(decl.Write) if not n.startswith("_")}

    class Sender:
        def __init__(self, address):
            self.address = address

        def __getattr__(self, name):
            assert name in write_names, name
            count = len(_inspect.signature(getattr(decl.Write, name)).parameters) - 1

            def call(*args):
                assert not world.inside, "emit inside the nondeterministic block"
                assert len(args) == count, name
                world.sent.append((self.address.as_hex, name, args))
            return call

    class Proxy:
        def __init__(self, address):
            self.address = address

        def emit(self, *, value=0):
            world.values.append(value)
            return Sender(self.address)

    return Proxy


evm = _t.SimpleNamespace(contract_interface=_contract_interface)
