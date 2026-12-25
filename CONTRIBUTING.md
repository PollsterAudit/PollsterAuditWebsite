# Contributing

Thanks for wanting to help! You don't need to be a developer, improving translations and reporting bugs is just as useful.

If you're planning something big, please open an [issue](https://github.com/PollsterAudit/PollsterAuditWebsite/issues) or ask on [Discord](https://discord.gg/6grVnjE3DC) first, so that nobody ends up working on the same thing.

## Reporting bugs

Open an [issue](https://github.com/PollsterAudit/PollsterAuditWebsite/issues) that includes:
- What you were expecting, and what happened instead
- The full link of the page, since it contains the date range & polling firm you were looking at
- Your browser & device

If a poll is missing or has the wrong numbers, please report it to the [API](https://github.com/PollsterAudit/PollsterAuditApi/issues) instead. That's where all the data comes from.

## Running the website

Follow the [Getting Started](README.md#-getting-started-for-developers) section of the README.

The local website uses the live API, so you don't need to run it yourself.

## Project structure

| Path                      | Description                                          |
|---------------------------|------------------------------------------------------|
| `src/*/index.html`        | The pages                                            |
| `src/_includes`           | Parts shared by every page, like the navbar & footer |
| `src/_data/lang`          | Translations                                         |
| `src/assets/main.js`      | Loads the data from the API, and draws the charts    |
| `src/assets/stats.js`     | The statistics used to compare polling firms         |
| `src/assets/charts.js`    | Shared between the pages that have their own graphs  |
| `src/assets/deepDive.js`  | Draws the graphs on the deep dive page               |
| `src/assets/simulator.js` | The simulator, along with its graphs                 |
| `src/assets/whatIf.js`    | Simulates changing the actual polls                  |
| `src/assets/lang.js`      | Makes translations available to `main.js`            |
| `tests`                   | Tests, run them using `node --test tests/*.test.js`  |

## Translations

Every text needs to be in both `src/_data/lang/en.json` and `src/_data/lang/fr.json`, using the same key.

- Use `{% t 'key' %}` to show a translation on a page. It looks for the key within the page's own section first, based on the `subset` at the top of the page.
- Longer pages use lists of text instead, like `sections` in `methodology`. Both languages need to have the same amount.
- Text used by `main.js` also needs to be added to `src/assets/lang.js`.

If you only speak one of the languages, mention it in your pull request and someone will help with the other one.

## Adding a page

1. Create `src/<page>/index.html`, you can copy the top of an existing page. Set `processApi: true` if it uses polling data, and add any other files it needs from `src/assets` to `scripts`.
2. Add a section named after its `subset` to both translation files, with a `slug`, `title`, and `description`.
3. Link to it from `src/_includes/navbar.html` or `src/_includes/footer.html`.

## Pull requests

- Create a branch from `main`.
- Keep each commit to a single change, and explain why if it isn't obvious.
- Check your changes in both languages, in light & dark mode, and on a small screen.
- The website needs to build without any errors. This is checked automatically.

Everything merged into `main` goes live right away.

## License

By contributing, you agree that your work will be licensed under the [GPL-3.0](LICENSE).
