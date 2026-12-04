# Block markup cheat sheet

Copy exactly. Comment JSON and HTML classes must match. One blank line between sibling blocks.

## Paragraph
```
<!-- wp:paragraph -->
<p>Text with <a href="/contact-us/">link</a> and <strong>bold</strong>.</p>
<!-- /wp:paragraph -->
```

## Headings (h2 default, others need "level")
```
<!-- wp:heading -->
<h2 class="wp-block-heading">Title</h2>
<!-- /wp:heading -->

<!-- wp:heading {"level":3} -->
<h3 class="wp-block-heading">Title</h3>
<!-- /wp:heading -->
```

## List (ordered: `{"ordered":true}` + `<ol class="wp-block-list">`)
```
<!-- wp:list -->
<ul class="wp-block-list"><!-- wp:list-item -->
<li>Item</li>
<!-- /wp:list-item -->

<!-- wp:list-item -->
<li>Item</li>
<!-- /wp:list-item --></ul>
<!-- /wp:list -->
```
With class: `<!-- wp:list {"className":"three-cols-list"} -->` + `<ul class="wp-block-list three-cols-list">`.

## Image
```
<!-- wp:image {"sizeSlug":"full","linkDestination":"none","className":"rounded-image"} -->
<figure class="wp-block-image size-full rounded-image"><img src="/wp-content/uploads/2026/11/name.jpg" alt="Alt text"/></figure>
<!-- /wp:image -->
```
If an existing page gives the real id: add `"id":123` to the JSON **and** `class="wp-image-123"` to the img.

## Columns (text + image). Widths optional
```
<!-- wp:columns -->
<div class="wp-block-columns"><!-- wp:column {"width":"66.66%"} -->
<div class="wp-block-column" style="flex-basis:66.66%"><!-- paragraphs here --></div>
<!-- /wp:column -->

<!-- wp:column {"width":"33.33%"} -->
<div class="wp-block-column" style="flex-basis:33.33%"><!-- image here --></div>
<!-- /wp:column --></div>
<!-- /wp:columns -->
```

## Buttons
```
<!-- wp:buttons -->
<div class="wp-block-buttons"><!-- wp:button -->
<div class="wp-block-button"><a class="wp-block-button__link wp-element-button" href="/contact-us/">Contact Us</a></div>
<!-- /wp:button --></div>
<!-- /wp:buttons -->
```
New tab: `<!-- wp:button {"linkTarget":"_blank","rel":"noopener"} -->` + `target="_blank" rel="noopener"` on the `<a>`.

## Table
```
<!-- wp:table -->
<figure class="wp-block-table"><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table></figure>
<!-- /wp:table -->
```
(If thead is used: `<!-- wp:table {"hasFixedLayout":false} -->` is not required; keep it plain.)

## Separator
```
<!-- wp:separator -->
<hr class="wp-block-separator has-alpha-channel-opacity"/>
<!-- /wp:separator -->
```

## YouTube embed
```
<!-- wp:embed {"url":"https://www.youtube.com/watch?v=ID","type":"video","providerNameSlug":"youtube","responsive":true,"className":"wp-embed-aspect-16-9 wp-has-aspect-ratio"} -->
<figure class="wp-block-embed is-type-video is-provider-youtube wp-block-embed-youtube wp-embed-aspect-16-9 wp-has-aspect-ratio"><div class="wp-block-embed__wrapper">
https://www.youtube.com/watch?v=ID
</div></figure>
<!-- /wp:embed -->
```

## Map / iframe / anything custom → HTML block
```
<!-- wp:html -->
<iframe title="Map" src="https://www.google.com/maps?q=ADDRESS&amp;output=embed" width="100%" height="340" loading="lazy" style="border:0;"></iframe>
<!-- /wp:html -->
```

## Form (CF7) area
```
<!-- wp:group {"metadata":{"name":"InternalShortcode","categories":[]},"className":"internal-shortcode-v2","layout":{"type":"constrained"}} -->
<div class="wp-block-group internal-shortcode-v2"><!-- wp:columns {"metadata":{"categories":[],"name":"shortcode-area"},"className":"internal-page__shortcode"} -->
<div class="wp-block-columns internal-page__shortcode"><!-- wp:column -->
<div class="wp-block-column"><!-- wp:shortcode -->
[contact-form-7 id="123" title="Form Title"]
<!-- /wp:shortcode --></div>
<!-- /wp:column --></div>
<!-- /wp:columns --></div>
<!-- /wp:group -->
```
