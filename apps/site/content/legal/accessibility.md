---
title: Accessibility statement
description: How accessible the Flytower website is, what we know does not work well yet, and how to tell us about a problem.
lastUpdated: '2026-12-18'
---

We want as many people as possible to be able to use the Flytower website at `https://flytower.dev`,
whatever their device, connection or ability. This statement says what we are aiming for, how far we
have got, and how to tell us when something does not work for you.

## What we are aiming for

Our target is the [Web Content Accessibility Guidelines (WCAG) 2.2](https://www.w3.org/TR/WCAG22/) at
level AA. In practice that means you should be able to:

- use the whole site with a keyboard alone, with a visible focus indicator and a link to skip to the
  main content;
- use it with a screen reader, with pages that have sensible headings, landmarks, link text and
  alternative text for meaningful images;
- zoom to 400% without content being cut off or needing to scroll in two directions;
- read text that has enough contrast against its background, in both the light and the dark theme;
- choose a light or dark theme;
- browse without animation if your device is set to reduce motion;
- understand status information without relying on colour alone;
- read the documentation without JavaScript being essential for the content itself.

We also try to write in plain English, and to explain technical terms the first time they appear.

We are not there yet on every point. The next section says where we fall short.

## How accessible the site is

This website is **partially compliant** with WCAG 2.2 level AA. Most of it meets the standard, and the
problems below are the ones we know about.

Known problems:

- **Low-contrast small text.** In the dark theme, some small grey captions and the comments inside code
  samples do not have enough contrast against their background.
- **Links shown by colour alone.** In the light theme, a few links inside paragraphs on the Sponsor and
  Advertise pages are not underlined, so they can be hard to tell apart from the text around them.
- **Sideways scrolling when zoomed.** At 400% zoom, or on a very narrow screen, the changelog and one
  documentation page scroll sideways.
- **A code box that needs a mouse.** The install command on the home page can only be scrolled with a
  mouse or touch. The copy button beside it works from the keyboard.
- **A small link.** The "Edit this page" link in the documentation is smaller than the recommended
  minimum size for a tap target.
- **Theme does not follow your device.** The site starts in the dark theme whatever your device is set
  to. You can switch to the light theme with the button in the header, and the choice is remembered.
- **No skip link.** There is no "skip to main content" link yet, so keyboard users tab through the
  header on each page.

We are tracking these in the project's
[issue tracker](https://github.com/teamflytower/flytower/issues/335) and will remove each one from this
list as it is fixed. We have not yet tested the site with a screen reader, so there may be problems we
do not know about.

Some content is outside our control and may not meet the same standard:

- code samples and terminal output, which can be long and may need horizontal scrolling at high zoom;
- sponsor logos and adverts supplied by other people. We ask for alternative text and reject anything
  that flashes or moves;
- the check that keeps bots out of the mailing list form, which is provided by Cloudflare;
- other websites we link to, such as GitHub, Ko-fi, Discord and hosting providers.

## How we test

This statement is based on our own checks and not on an independent audit. On 18 December 2026 we:

- ran automated checks against the WCAG 2.2 level A and AA rules on 16 pages, in both the light and the
  dark theme;
- checked each of those pages at a width equal to 400% zoom;
- checked the header and the legal pages with a keyboard alone.

We repeat these checks when the design changes. This statement was first prepared on 10 November 2026
and last updated on 18 December 2026.

## The Flytower software

This statement covers the website. The Flytower panel that you install on your own server is built with
the same aims and the same components, and accessibility problems in it are treated as bugs. Please
report them in the same way.

## Tell us about a problem

If you find something you cannot use, or you need information from this website in a different format,
please tell us:

- email [hello@flytower.dev](mailto:hello@flytower.dev);
- or open an issue in the [source repository](https://github.com/teamflytower/flytower/issues), if
  you are comfortable posting publicly.

It helps if you tell us the page address, what you were trying to do, and the browser and any assistive
technology you were using. Flytower is maintained by one person, so we aim to reply within 10 working
days, and we will tell you what we can do and by when.

## If you are not happy with our response

We take our duties under the Equality Act 2010 seriously. If you contact us and are not satisfied with
the answer, you can get advice from the
[Equality Advisory and Support Service](https://www.equalityadvisoryservice.com/). In Northern Ireland,
contact the [Equality Commission for Northern Ireland](https://www.equalityni.org/).

## Changes to this statement

We will review this statement at least once a year, and whenever the site's design changes
significantly. The date at the top shows when it was last updated.
