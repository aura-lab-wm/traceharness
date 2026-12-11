"""Browser-use runs started from a machine's page (docs/BROWSER.md).

AgentLab's GenericAgent works BrowserGym's web tasks in a headless browser on this computer; the model it asks is one
a machine serves (the machine page's Serve or Use it). The agent needs its own Python (agentlab and browsergym, which
TraceHarness does not install): episodes.py runs there, jobs.py here starts it, reads what it reports and imports
each finished episode, screenshots and all, through the AgentRewardBench adapter.
"""
