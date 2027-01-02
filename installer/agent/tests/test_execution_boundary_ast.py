"""AST regression guard for the HIS agent's runtime execution boundary."""
import ast
import unittest
from pathlib import Path

AGENT_ROOT = Path(__file__).resolve().parents[1]
DYNAMIC_CODE_CALLS = {"eval", "exec", "compile"}
OS_SHELL_HELPERS = {
    "system", "popen", "spawnl", "spawnle", "spawnlp", "spawnlpe",
    "spawnv", "spawnve", "spawnvp", "spawnvpe",
    "execl", "execle", "execlp", "execv", "execve", "execvp", "execvpe",
    "posix_spawn", "posix_spawnp", "startfile",
}
SUBPROCESS_COMMANDS = {"run", "Popen", "call", "check_call", "check_output"}
SUBPROCESS_SHELL_HELPERS = {"getoutput", "getstatusoutput"}
SHELL_EXECUTABLES = {"bash", "sh", "dash", "zsh", "fish", "powershell", "pwsh", "cmd", "ssh", "telnet", "nc", "ncat", "socat"}
INLINE_CODE_FLAGS = {"-c", "-lc", "-e", "-command", "/c"}


def execution_boundary_violations(source: str) -> list[str]:
    tree = ast.parse(source)
    parents = {child: parent for parent in ast.walk(tree) for child in ast.iter_child_nodes(parent)}

    def enclosing_function_node(node: ast.AST) -> ast.AST | None:
        parent = parents.get(node)
        while parent is not None:
            if isinstance(parent, (ast.FunctionDef, ast.AsyncFunctionDef)):
                return parent
            parent = parents.get(parent)
        return None

    def enclosing_function(node: ast.AST) -> str | None:
        function_node = enclosing_function_node(node)
        return function_node.name if function_node is not None else None

    def assigned_argv_list(node: ast.AST, name: str) -> ast.List | ast.Tuple | None:
        function_node = enclosing_function_node(node)
        if function_node is None:
            return None
        matches = []
        for candidate in ast.walk(function_node):
            if enclosing_function_node(candidate) is not function_node:
                continue
            if isinstance(candidate, ast.Assign):
                target_names = {target.id for target in candidate.targets if isinstance(target, ast.Name)}
                if name in target_names:
                    matches.append(candidate.value)
            elif isinstance(candidate, ast.AnnAssign) and isinstance(candidate.target, ast.Name):
                if candidate.target.id == name:
                    matches.append(candidate.value)
        if len(matches) == 1 and isinstance(matches[0], (ast.List, ast.Tuple)):
            return matches[0]
        return None

    def check_argv(node: ast.AST, argv: ast.List | ast.Tuple, label: str) -> None:
        literals = [item.value.lower() for item in argv.elts if isinstance(item, ast.Constant) and isinstance(item.value, str)]
        executable = argv.elts[0].value if argv.elts and isinstance(argv.elts[0], ast.Constant) and isinstance(argv.elts[0].value, str) else ""
        if Path(executable).name.lower() in SHELL_EXECUTABLES or any(item in INLINE_CODE_FLAGS for item in literals):
            violations.append(f"line {node.lineno}: {label} shell, remote-shell and inline-code commands are forbidden")

    os_modules = {"os"}
    subprocess_modules = {"subprocess"}
    asyncio_modules = {"asyncio"}
    pty_modules = {"pty"}
    builtins_modules = {"builtins"}
    blocked_names = set(DYNAMIC_CODE_CALLS)
    subprocess_names = set(SUBPROCESS_COMMANDS)
    unsafe_star_import_lines: list[int] = []

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name == "os" or alias.name.startswith("os."):
                    os_modules.add(alias.asname or alias.name.split(".")[0])
                elif alias.name == "builtins":
                    builtins_modules.add(alias.asname or alias.name)
                elif alias.name == "subprocess":
                    subprocess_modules.add(alias.asname or alias.name)
                elif alias.name == "asyncio":
                    asyncio_modules.add(alias.asname or alias.name)
                elif alias.name == "pty":
                    pty_modules.add(alias.asname or alias.name)
        elif isinstance(node, ast.ImportFrom):
            if node.module in {"os", "subprocess", "asyncio", "pty", "builtins"} and any(alias.name == "*" for alias in node.names):
                unsafe_star_import_lines.append(node.lineno)
            for alias in node.names:
                local_name = alias.asname or alias.name
                if node.module == "os" and alias.name in OS_SHELL_HELPERS:
                    blocked_names.add(local_name)
                elif node.module == "subprocess" and alias.name in SUBPROCESS_SHELL_HELPERS:
                    blocked_names.add(local_name)
                elif node.module == "subprocess" and alias.name in SUBPROCESS_COMMANDS:
                    subprocess_names.add(local_name)
                elif node.module == "builtins" and alias.name in DYNAMIC_CODE_CALLS:
                    blocked_names.add(local_name)
                elif node.module == "asyncio" and alias.name in {"create_subprocess_shell", "create_subprocess_exec"}:
                    blocked_names.add(local_name)
                elif node.module == "pty" and alias.name == "spawn":
                    blocked_names.add(local_name)

    violations: list[str] = [
        f"line {line}: star imports from process, shell or dynamic-code modules are forbidden"
        for line in unsafe_star_import_lines
    ]
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue

        function = node.func
        function_name = function.id if isinstance(function, ast.Name) else None
        attribute_name = function.attr if isinstance(function, ast.Attribute) else None
        base_name = function.value.id if isinstance(function, ast.Attribute) and isinstance(function.value, ast.Name) else None

        if function_name in blocked_names:
            violations.append(f"line {node.lineno}: forbidden dynamic-code or shell helper call {function_name}()")
            continue
        if attribute_name in OS_SHELL_HELPERS and base_name in os_modules:
            violations.append(f"line {node.lineno}: forbidden os.{attribute_name}() shell/process helper")
            continue
        if attribute_name in DYNAMIC_CODE_CALLS and base_name in builtins_modules:
            violations.append(f"line {node.lineno}: forbidden builtins.{attribute_name}() dynamic-code call")
            continue
        if attribute_name in SUBPROCESS_SHELL_HELPERS and base_name in subprocess_modules:
            violations.append(f"line {node.lineno}: forbidden subprocess shell helper {attribute_name}()")
            continue
        if attribute_name in {"create_subprocess_shell", "create_subprocess_exec"} and base_name in asyncio_modules:
            violations.append(f"line {node.lineno}: forbidden asyncio.{attribute_name}()")
            continue
        if attribute_name == "spawn" and base_name in pty_modules:
            violations.append(f"line {node.lineno}: forbidden pty.spawn()")
            continue

        if function_name == "run_fixed":
            argv_node = node.args[0] if node.args else None
            argv_list = argv_node if isinstance(argv_node, (ast.List, ast.Tuple)) else (
                assigned_argv_list(node, argv_node.id) if isinstance(argv_node, ast.Name) else None
            )
            if argv_list is None:
                violations.append(f"line {node.lineno}: run_fixed must receive an explicit argv list/tuple")
            else:
                check_argv(node, argv_list, "run_fixed")

        is_subprocess_call = (
            (attribute_name in SUBPROCESS_COMMANDS and base_name in subprocess_modules)
            or function_name in subprocess_names
        )
        if not is_subprocess_call:
            continue

        shell_keyword = next((keyword.value for keyword in node.keywords if keyword.arg == "shell"), None)
        if shell_keyword is not None and not (
            isinstance(shell_keyword, ast.Constant) and shell_keyword.value is False
        ):
            violations.append(f"line {node.lineno}: subprocess shell must be absent or literal False")

        argv_node = node.args[0] if node.args else None
        argv_list = argv_node if isinstance(argv_node, (ast.List, ast.Tuple)) else (
            assigned_argv_list(node, argv_node.id) if isinstance(argv_node, ast.Name) else None
        )
        wrapper_parameter = (
            isinstance(argv_node, ast.Name) and argv_node.id == "argv"
            and enclosing_function(node) == "run_fixed"
        )
        if argv_list is None and not wrapper_parameter:
            violations.append(f"line {node.lineno}: subprocess command must be an explicit argv list/tuple")
        elif argv_list is not None:
            check_argv(node, argv_list, "subprocess")

        if any(keyword.arg in {"executable", "preexec_fn"} for keyword in node.keywords):
            violations.append(f"line {node.lineno}: subprocess executable override and preexec_fn are forbidden")

    return violations


class InstallerAgentExecutionBoundaryTests(unittest.TestCase):
    def test_every_runtime_module_has_a_bounded_execution_boundary(self):
        runtime_modules = sorted(
            path for path in AGENT_ROOT.rglob("*.py")
            if "tests" not in path.relative_to(AGENT_ROOT).parts
        )
        self.assertTrue(runtime_modules, "No HIS agent runtime modules were discovered.")
        failures = []
        for path in runtime_modules:
            violations = execution_boundary_violations(path.read_text(encoding="utf-8"))
            failures.extend(f"{path.relative_to(AGENT_ROOT)}: {item}" for item in violations)
        self.assertEqual(failures, [], "\n".join(failures))

    def test_guard_rejects_dynamic_code_shell_helpers_and_unbounded_commands(self):
        forbidden_examples = (
            "eval(user_input)",
            "exec(source)",
            "import os\nos.system(command)",
            "from os import popen as run_command\nrun_command(command)",
            "import subprocess\nsubprocess.run(command)",
            "import subprocess\nsubprocess.getoutput(command)",
            "import subprocess\nsubprocess.run(['bash', '-c', command])",
            "import subprocess\nsubprocess.run(['/usr/bin/python3', '-c', source])",
            "import subprocess\nsubprocess.Popen(['ssh', 'host', 'command'])",
            "import subprocess\ndef run_fixed(argv):\n    subprocess.Popen(argv, shell=False)\nrun_fixed(command)",
            "import subprocess\nsubprocess.run(['tool'], shell=True)",
            "import asyncio\nasyncio.create_subprocess_shell(command)",
            "import asyncio\nasyncio.create_subprocess_exec(command)",
            "from asyncio import create_subprocess_exec as launch\nlaunch(command)",
            "import os\nos.posix_spawn(path, argv, env)",
            "import pty\npty.spawn(\"/bin/sh\")",
            "from pty import spawn as launch\nlaunch(command)",
            "import builtins\nbuiltins.eval(source)",
            "import os.path\nos.system(command)",
            "from os import *\nsystem(command)",
            "from subprocess import *\nrun(command)",
            "from asyncio import *\ncreate_subprocess_shell(command)",
            "from builtins import *\neval(source)",
        )
        for source in forbidden_examples:
            with self.subTest(source=source):
                self.assertTrue(execution_boundary_violations(source))

    def test_guard_allows_explicit_argv_and_shell_false(self):
        source = (
            "import subprocess\n"
            "subprocess.run(['/usr/bin/openssl', 'version'], shell=False, check=True)\n"
            "subprocess.Popen(['/usr/bin/python3', '/opt/proxui/status.py'])\n"
            "def run_fixed(argv):\n    subprocess.Popen(argv, shell=False)\n"
            "def probe():\n    command = ['/usr/sbin/pct', 'status', '101']\n    run_fixed(command)\n"
            "probe()\n"
        )
        self.assertEqual(execution_boundary_violations(source), [])


if __name__ == "__main__":
    unittest.main()
