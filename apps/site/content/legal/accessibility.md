---
title: Accessibility statement
description: How accessible the Flytower website is, what we know does not work well yet, and how to tell us about a problem.
lastUpdated: '2026-12-21'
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

The next section says how close we are.

## How accessible the site is

This website is **partially compliant** with WCAG 2.2 level AA. Our own checks found no failures, but
we have not yet tested the site with a screen reader, so there may be problems we do not know about.
We will update this statement once we have.

The problems found in our December 2026 check have been fixed: low-contrast text, links shown by
colour alone, sideways scrolling when zoomed, a code box that needed a mouse, a small link, the missing
skip link, and a theme that ignored your device's setting. The project's
[issue tracker](https://github.com/teamflytower/flytower/issues/335) has the details.

Some content is outside our control and may not meet the same standard:

- code samples and terminal output, which can be long and may need horizontal scrolling at high zoom;
- sponsor logos and adverts supplied by other people. We ask for alternative text and reject anything
  that flashes or moves;
- the check that keeps bots out of the mailing list form, which is provided by Cloudflare;
- other websites we link to, such as GitHub, Ko-fi, Discord and hosting providers.

## How we test

This statement is based on our own checks and not on an independent audit. On 18 December 2026 we
first ran the checks below, and on 21 December 2026 we ran them again after fixing what they found:

- ran automated checks against the WCAG 2.2 level A and AA rules on 16 pages, in both the light and the
  dark theme;
- checked each of those pages at a width equal to 400% zoom;
- checked the header, the skip link, the install command, the documentation and the legal pages with
  a keyboard alone.

We repeat these checks when the design changes. This statement was first prepared on 10 November 2026
and last updated on 21 December 2026.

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
