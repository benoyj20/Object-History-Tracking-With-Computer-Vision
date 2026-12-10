"""FastAPI history service: the only backend of the web page.

Joint ownership. It opens the SQLite history read-only, holds the Claude API key, and makes
every Claude call; the web app reaches it server-side through OBJHIST_API_URL (ADR 0004).
"""
