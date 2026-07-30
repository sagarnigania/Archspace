"""
Converts the HTML produced by the Quill rich-text editor (Terms & Conditions
fields in Settings -> Policies & Specifications) into the small subset of
markup ReportLab's Paragraph flowable understands, so bold/italic/underline/
lists typed in the browser actually render as bold/italic/underline/lists in
the generated PDF - not as literal "<strong>" text.

ReportLab's Paragraph supports a tiny, fixed set of tags: <b> <i> <u> <br/>
<super> <sub> <font color="..">. It does NOT understand <p>, <div>, <ul>,
<li>, <strong>, <em>, or any class/style attributes - those need to be
translated or stripped, which is what this module does.
"""
import re
from html import unescape
from html.parser import HTMLParser


class _QuillToReportLab(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out = []
        # Quill 2.x always wraps list items in <ol>, even for bullet lists -
        # the actual type ("bullet" or "ordered") lives in a data-list
        # attribute on each <li>, not on the wrapper tag. We track counters
        # per nesting depth so ordered lists number correctly and bullet
        # lists never do, regardless of which wrapper tag shows up.
        self.list_depth = 0
        self.ordered_counters = {}
        self._last_list_tag = None

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        attrs = dict(attrs)
        if tag in ("strong", "b"):
            self.out.append("<b>")
        elif tag in ("em", "i"):
            self.out.append("<i>")
        elif tag == "u":
            self.out.append("<u>")
        elif tag in ("s", "strike", "del"):
            self.out.append("<strike>")
        elif tag == "br":
            self.out.append("<br/>")
        elif tag in ("ul", "ol"):
            self.list_depth += 1
        elif tag == "li":
            list_type = attrs.get("data-list")
            # Fall back to treating a bare <li> (no data-list attr, e.g. from
            # semantic <ul>/<ol> pasted from elsewhere) as ordered only if
            # it's literally inside an <ol> - otherwise bullet is the safer
            # default since that's Quill's most common case.
            if list_type is None:
                list_type = "ordered" if self._last_list_tag == "ol" else "bullet"
            depth_key = max(self.list_depth, 1)
            if list_type == "ordered":
                self.ordered_counters[depth_key] = self.ordered_counters.get(depth_key, 0) + 1
                prefix = f"{self.ordered_counters[depth_key]}. "
            else:
                prefix = "• "
            indent = "&nbsp;&nbsp;&nbsp;&nbsp;" * max(0, depth_key - 1)
            self.out.append(f"{indent}{prefix}")
        elif tag == "p" or tag == "div":
            pass  # paragraph breaks are handled on endtag to avoid a leading blank line
        if tag in ("ul", "ol"):
            self._last_list_tag = tag
        # anything else (span, class attrs, etc.) is silently dropped - only
        # the tag disappears, its text content still comes through via handle_data

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in ("strong", "b"):
            self.out.append("</b>")
        elif tag in ("em", "i"):
            self.out.append("</i>")
        elif tag == "u":
            self.out.append("</u>")
        elif tag in ("s", "strike", "del"):
            self.out.append("</strike>")
        elif tag in ("p", "div", "li"):
            self.out.append("<br/>")
        elif tag in ("ul", "ol"):
            self.ordered_counters.pop(max(self.list_depth, 1), None)
            self.list_depth = max(0, self.list_depth - 1)
            self.out.append("<br/>")

    def handle_data(self, data):
        # Escape any raw '<' '>' '&' the person typed as literal text so it
        # can't be mistaken for markup once we hand this to ReportLab.
        safe = data.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        self.out.append(safe)

    def get_text(self):
        result = "".join(self.out)
        # Collapse runs of <br/> (from adjacent empty paragraphs) down to at
        # most two, and trim a leading/trailing one.
        result = re.sub(r"(<br/>\s*){3,}", "<br/><br/>", result)
        result = re.sub(r"^(<br/>\s*)+", "", result)
        result = re.sub(r"(<br/>\s*)+$", "", result)
        return result.strip()


def quill_html_to_pdf_markup(html):
    """Converts Quill-editor HTML into ReportLab Paragraph-safe markup.
    Falls back gracefully to plain-text-with-<br/> if given non-HTML
    (e.g. content saved before the rich text editor existed)."""
    if not html:
        return ""
    html = html.strip()
    if "<" not in html:
        # Plain text (pre-rich-text-editor legacy content) - just convert
        # newlines the way the old code used to.
        return unescape(html).replace("\n", "<br/>")
    parser = _QuillToReportLab()
    try:
        parser.feed(html)
        return parser.get_text()
    except Exception:
        # Never let a malformed-HTML edge case break PDF generation - strip
        # all tags and fall back to plain text.
        text = re.sub(r"<[^>]+>", " ", html)
        return unescape(text).strip()


def quill_html_to_plain_text(html):
    """Strips all markup for use in plain-text contexts (WhatsApp captions,
    the plain-text part of an email) - keeps line breaks as newlines."""
    if not html:
        return ""
    html = re.sub(r"</p>|</div>|</li>|<br\s*/?>", "\n", html, flags=re.IGNORECASE)
    html = re.sub(r"<[^>]+>", "", html)
    text = unescape(html).strip()
    return re.sub(r"\n{3,}", "\n\n", text)
