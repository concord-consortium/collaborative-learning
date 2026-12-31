import { documentSummarizer, normalize } from './ai-summarizer';
import { SharedModelMapEntry, TileHandler, TileHandlerParams } from './ai-summarizer-types';
import documentSummarizerWithDrawings from './ai-summarizer-with-drawings';
import { defaultTileHandlers } from './ai-tile-summarizer';

describe('ai-summarizer', () => {
  describe('documentSummarizer', () => {
    describe('basic functionality', () => {
      it('should handle empty content', () => {
        const result = documentSummarizer({}, {});
        expect(result).toContain('This is an empty CLUE document with no content.');
      });

      it('should handle null content', () => {
        const result = documentSummarizer(null, {});
        expect(result).toContain('This is an empty CLUE document with no content.');
      });

      it('should handle undefined content', () => {
        // undefined gets stringified to "undefined" which fails JSON parsing
        expect(() => documentSummarizer(undefined, {})).toThrow('Failed to parse content in aiSummarizer');
      });
    });

    describe('simple document structure', () => {
      it('should handle document with single row and no sections', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'Hello World'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('The CLUE document consists of one or more rows');
        expect(result).toContain('Hello World');
        expect(result).toContain('This tile contains the following Markdown text content');

        // Check heading levels for single row without sections
        expect(result).toContain('# CLUE Document Summary');
        expect(result).toContain('## Row 1');
        expect(result).toContain('### Tile 1');
      });

      it('should handle document with multiple rows and no sections', () => {
        const content = {
          rowOrder: ['row1', 'row2'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            },
            row2: {
              tiles: [{ tileId: 'tile2' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'First row'
              }
            },
            tile2: {
              id: 'tile2',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'Second row'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('The CLUE document consists of one or more rows');
        expect(result).toContain('First row');
        expect(result).toContain('Second row');

        // Check heading levels for multiple rows without sections
        expect(result).toContain('# CLUE Document Summary');
        expect(result).toContain('## Row 1');
        expect(result).toContain('## Row 2');
        expect(result).toContain('### Tile 1');
        expect(result).toContain('### Tile 2');
      });
    });

    describe('document with sections', () => {
      it('should handle document with sections and rows', () => {
        const content = {
          rowOrder: ['header1', 'row1', 'header2', 'row2'],
          rowMap: {
            header1: {
              isSectionHeader: true,
              sectionId: 'section1'
            },
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            },
            header2: {
              isSectionHeader: true,
              sectionId: 'section2'
            },
            row2: {
              tiles: [{ tileId: 'tile2' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'Section 1 content'
              }
            },
            tile2: {
              id: 'tile2',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'Section 2 content'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('The CLUE document consists of one or more sections');
        expect(result).toContain('Section 1 content');
        expect(result).toContain('Section 2 content');

        // Check heading levels for documents with sections
        expect(result).toContain('# CLUE Document Summary');
        expect(result).toContain('## Section 1');
        expect(result).toContain('## Section 2');
        expect(result).toContain('### Row 1');
        expect(result).toContain('### Row 2');
        expect(result).toContain('#### Tile 1');
        expect(result).toContain('#### Tile 2');
      });
    });

    describe('tile types', () => {
      it('should handle text tiles with markdown format', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'markdown',
                text: '# Heading\n\nThis is **bold** text.'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('# Heading');
        expect(result).toContain('This is **bold** text.');
        expect(result).toContain('Markdown text content');
      });

      it('should handle text tiles with slate format', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'slate',
                // eslint-disable-next-line max-len
                text: "{\"object\":\"value\",\"document\":{\"children\":[{\"type\":\"paragraph\",\"children\":[{\"text\":\"Some \"},{\"text\":\"text\",\"bold\":true},{\"text\":\" in tile\"}]}]}}"
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        // Slate format is converted to markdown
        expect(result).toContain('Some **text** in tile');
        expect(result).toContain('Markdown text content');
      });

      it('should handle text tiles with plain format', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'plain',
                text: 'Plain text content'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('Plain text content');
        expect(result).toContain('plain text content');
      });

      it('should handle image tiles', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Image'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('This tile contains a static image');
      });

      it('should handle table tiles', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Table'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('This tile contains a table');
      });

      it('should handle drawing tiles', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Drawing'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('This tile contains a drawing');
      });

      it('should name each object in a drawing tile', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Drawing',
                objects: [
                  { id: 'r1', type: 'rectangle', x: 40, y: 20, width: 120, height: 80, fill: '#0069ff' }
                ]
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('| r1 | rectangle | 40, 20 | 120 x 80 |');
      });

      it('should handle data flow tiles', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Dataflow'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('This tile contains a dataflow diagram');
      });

      describe('question tiles', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Question',
              }
            },
          }
        };

        it('should handle empty question tiles', () => {
          const result = documentSummarizer(content, {});
          expect(result).toContain('This is a question for students to answer');
          expect(result).toContain('This question does not contain any response tiles');
        });

        it('should handle question tiles with a prompt and no response row', () => {
          const contentWithPrompt = JSON.parse(JSON.stringify(content));
          contentWithPrompt.tileMap.tile1.content = {
            type: 'Question',
            rowOrder: ['qRow1'],
            rowMap: {
              qRow1: {
                tiles: [{ tileId: 'prompt' }],
              },
            }
          };
          contentWithPrompt.tileMap = {
            ...contentWithPrompt.tileMap,
            prompt: {
              id: 'prompt',
              content: {
                type: 'Text',
                format: 'plain',
                text: 'Why is the sky blue?'
              }
            },
          };
          const result = documentSummarizer(contentWithPrompt, {});
          expect(result).toContain('This is a question for students to answer');
          expect(result).toContain('# Question Prompt');
          expect(result).toContain('This question does not contain any response tiles');
        });

        it('should handle question tiles with prompt and response', () => {
          const contentWithResponses = JSON.parse(JSON.stringify(content));
          contentWithResponses.tileMap.tile1.content = {
            type: 'Question',
            rowOrder: ['qRow1', 'qRow2'],
            rowMap: {
              qRow1: {
                tiles: [{ tileId: 'prompt' }],
              },
              qRow2: {
                tiles: [{tileId: 'response'}],
              }
            }
          };
          contentWithResponses.tileMap = {
            ...contentWithResponses.tileMap,
            prompt: {
              id: 'prompt',
              content: {
                type: 'Text',
                format: 'plain',
                text: 'Why is the sky blue?'
              }
            },
            response: {
              id: 'response',
              content: {
                type: 'Text',
              }
            }
          };

          const result = documentSummarizer(contentWithResponses, {});
          expect(result).toContain('This is a question for students to answer');
          expect(result).toContain('# Question Prompt');
          expect(result).toContain('# Question Response');
        });

        it('should skip a response row entry whose tile is missing', () => {
          const withMissing = JSON.parse(JSON.stringify(content));
          withMissing.tileMap.tile1.content = {
            type: 'Question',
            rowOrder: ['qRow1', 'qRow2'],
            rowMap: {
              qRow1: { tiles: [{ tileId: 'prompt' }] },
              qRow2: { tiles: [{ tileId: 'gone' }, { tileId: 'response' }] }
            }
          };
          withMissing.tileMap = {
            ...withMissing.tileMap,
            prompt: { id: 'prompt', content: { type: 'Text', format: 'plain', text: 'Why is the sky blue?' } },
            response: { id: 'response', content: { type: 'Text', format: 'plain', text: 'Light scatters.' } }
          };
          const result = documentSummarizer(withMissing, {});
          expect(result).toContain('# Question Response');
          expect(result).toContain("This tile's id is `response`.");
        });

        it('should name the prompt tile id, so what is inside it can be cited', () => {
          // The prompt is summarized by calling tileSummary directly rather than going through
          // tilesSummary, which is the only place the id line is emitted. A drawing used as a
          // prompt therefore gave every object an id while the tile holding them had none.
          const withDrawingPrompt = JSON.parse(JSON.stringify(content));
          withDrawingPrompt.tileMap.tile1.content = {
            type: 'Question',
            rowOrder: ['qRow1'],
            rowMap: { qRow1: { tiles: [{ tileId: 'prompt' }] } }
          };
          withDrawingPrompt.tileMap = {
            ...withDrawingPrompt.tileMap,
            prompt: {
              id: 'promptTileId',
              content: {
                type: 'Drawing',
                objects: [{ id: 'r1', type: 'rectangle', x: 0, y: 0, width: 10, height: 5 }]
              }
            }
          };

          const result = documentSummarizer(withDrawingPrompt, {});
          expect(result).toContain('| r1 | rectangle |');
          expect(result).toContain("This tile's id is `promptTileId`.");
        });
      });

      it('should handle placeholder tiles', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Placeholder'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        // Placeholder tiles return empty string, so they won't appear in the output
        expect(result).toContain('The CLUE document consists of one or more rows');
      });

      // An AI tile holds the model's own output. Summarizing it shows the model its last answer
      // as part of the student's document, and moves the summary every time the tile refreshes.
      it('leaves an AI tile out of the summary, keeping the student work in', () => {
        const contentWith = (aiText: string) => ({
          rowOrder: ['row1'],
          rowMap: { row1: { tiles: [{ tileId: 'tile1' }, { tileId: 'tile2' }], isSectionHeader: false } },
          tileMap: {
            tile1: { id: 'tile1', content: { type: 'Text', format: 'markdown', text: 'the student wrote this' } },
            tile2: { id: 'tile2', content: { type: 'AI', prompt: 'give tips', text: aiText, description: 'd' } }
          }
        });

        const result = documentSummarizer(contentWith('the first AI answer'), {});

        expect(result).toContain('the student wrote this');
        expect(result).not.toContain('the first AI answer');
        expect(result).not.toContain('give tips');
        // The refresh the gate depends on: a new answer must not change the summary.
        expect(result).toBe(documentSummarizer(contentWith('a completely different AI answer'), {}));
      });

      it('should handle unknown tile types with generic description', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'UnknownType',
                someProperty: 'some value'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('This tile contains unknowntype content');
        expect(result).toContain('someProperty is "some value"');
      });
    });

    describe('data sets', () => {
      it('should handle documents with data sets', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Table'
              }
            }
          },
          sharedModelMap: {
            dataSet1: {
              sharedModel: {
                type: 'SharedDataSet',
                providerId: 'provider1',
                dataSet: {
                  name: 'Sample Data',
                  attributes: [
                    { name: 'Name', values: ['Alice', 'Bob'] },
                    { name: 'Age', values: ['25', '30'] }
                  ],
                  cases: [
                    { Name: 'Alice', Age: '25' },
                    { Name: 'Bob', Age: '30' }
                  ]
                }
              },
              tiles: ['tile1']
            }
          }
        };

        const result = documentSummarizer(content, {});
        // The data set linking happens in the normalize function, but the tile handler
        // doesn't seem to be getting the sharedDataSet. Let's check what's actually in the output.
        expect(result).toContain('This tile contains a table');
        expect(result).toContain('Data Sets');
        expect(result).toContain('Sample Data');
        expect(result).toContain('1 data set');
      });

      // `name` is authored, not guaranteed (curriculum content can omit it), so the "Data Sets"
      // heading must not literally read "undefined" when it is missing.
      it('names an unnamed data set by id in the Data Sets heading instead of saying "undefined"', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: { row1: { tiles: [{ tileId: 'tile1' }], isSectionHeader: false } },
          tileMap: { tile1: { id: 'tile1', content: { type: 'Table' } } },
          sharedModelMap: {
            dataSet1: {
              sharedModel: {
                type: 'SharedDataSet',
                providerId: 'provider1',
                dataSet: {
                  id: 'ds1',
                  attributes: [{ name: 'Name', values: ['Alice'] }],
                  cases: [{ Name: 'Alice' }]
                }
              },
              tiles: ['tile1']
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('Data set ds1');
        expect(result).not.toContain('undefined');
      });

      describe('the dataSetTables option', () => {
        const withData = {
          rowOrder: ['row1'],
          rowMap: { row1: { tiles: [{ tileId: 'tile1' }], isSectionHeader: false } },
          tileMap: { tile1: { id: 'tile1', content: { type: 'Table' } } },
          sharedModelMap: {
            dataSet1: {
              sharedModel: {
                type: 'SharedDataSet',
                providerId: 'provider1',
                dataSet: {
                  name: 'Sample Data',
                  attributes: [
                    { name: 'Name', values: ['Alice', 'Bob'] },
                    { name: 'Age', values: ['25', '30'] }
                  ],
                  cases: [
                    { Name: 'Alice', Age: '25' },
                    { Name: 'Bob', Age: '30' }
                  ]
                }
              },
              tiles: ['tile1']
            }
          }
        };

        // The document-level "Data Sets" summary (documentSummary in ai-summarizer.ts) and this
        // tile's own per-tile rendering (handle-table-tile.ts) read the same option but do not
        // share a default: the document-level summary always shows every case's data, while a
        // table tile shows nothing beyond a one-line mention of the data set's name.
        it('by default, describes the data set at the document level but says nothing about its ' +
           'rows at the tile level', () => {
          const result = documentSummarizer(withData, {});
          expect(result).toContain('This tile contains a table which uses the "Sample Data"');
          // Nothing about rows/cases appears before the document-level "Data Sets" section -- the
          // tile-level mention is exactly one sentence, with no Markdown table of its own.
          const tileLevelText = result.slice(0, result.indexOf('# Data Sets'));
          expect(tileLevelText).not.toContain('Alice');
          expect(tileLevelText).not.toContain('| Name |');
          // The document-level summary is unaffected and still shows the real rows.
          expect(result).toContain('Alice');
          expect(result).toContain('| Name |');
        });

        it('an explicit "full" additionally shows the tile\'s own row data, unlike the default', () => {
          const explicit = documentSummarizer(withData, { dataSetTables: 'full' });
          const tileLevelText = explicit.slice(0, explicit.indexOf('# Data Sets'));
          expect(tileLevelText).toContain('Alice');
          expect(tileLevelText).toContain('| Name |');
        });

        it('"schema-only" leaves the tile-level mention exactly as bare as the default, not full', () => {
          const schemaOnly = documentSummarizer(withData, { dataSetTables: 'schema-only' });
          const tileLevelText = schemaOnly.slice(0, schemaOnly.indexOf('# Data Sets'));
          expect(tileLevelText).toContain('This tile contains a table which uses the "Sample Data"');
          expect(tileLevelText).not.toContain('It has');
          expect(tileLevelText).not.toContain('| Name |');
        });

        it('keeps the schema and the case count but drops the case data', () => {
          const schemaOnly = documentSummarizer(withData, { dataSetTables: 'schema-only' });
          // The shape of the data survives: heading, attributes table, and how many cases there are.
          expect(schemaOnly).toContain('Sample Data');
          expect(schemaOnly).toContain('| Name |');
          expect(schemaOnly).toContain('There are 2 cases in this data set.');
          // The data itself does not.
          expect(schemaOnly).not.toContain('Alice');
          expect(schemaOnly).not.toContain('Bob');
          expect(schemaOnly).not.toContain('shown below in a Markdown table');
        });

        it('is shorter than the full summary, which is the point of having it', () => {
          expect(documentSummarizer(withData, { dataSetTables: 'schema-only' }).length)
            .toBeLessThan(documentSummarizer(withData, {}).length);
        });

        it('changes nothing for a document with no data sets', () => {
          const noData = {
            rowOrder: ['row1'],
            rowMap: { row1: { tiles: [{ tileId: 'tile1' }], isSectionHeader: false } },
            tileMap: { tile1: { id: 'tile1', content: { type: 'Table' } } }
          };
          expect(documentSummarizer(noData, { dataSetTables: 'schema-only' }))
            .toBe(documentSummarizer(noData, {}));
        });
      });

      it('should handle table tiles without shared data sets', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Table'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('This tile contains a table');
        expect(result).not.toContain('which uses the');
      });

      it('should display attributes in a table format with id, name, and expression columns', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Table'
              }
            }
          },
          sharedModelMap: {
            dataSet1: {
              sharedModel: {
                type: 'SharedDataSet',
                providerId: 'provider1',
                dataSet: {
                  id: 'ds1',
                  name: 'Test Data',
                  attributes: [
                    { id: 'attr1', name: 'w', values: ['1', '2'], formula: {} },
                    { id: 'attr2', name: 'x', values: ['-1', '-2'], formula: { display: '' } },
                    { id: 'attr3', name: 'y', values: ['2', '4'], formula: { display: 'x * 2' } },
                    { id: 'attr4', name: 'z', values: ['3', '6'], formula: { display: 'x + y' } }
                  ],
                  cases: [
                    { __id__: 'case1' },
                    { __id__: 'case2' }
                  ]
                }
              },
              tiles: ['tile1']
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('| attr1 | w |  |');
        expect(result).toContain('| attr2 | x |  |');
        expect(result).toContain('| attr3 | y | x * 2 |');
        expect(result).toContain('| attr4 | z | x + y |');
      });
    });

    describe('options', () => {
      it('should handle minimal option', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'Hello World'
              }
            }
          }
        };

        const result = documentSummarizer(content, { minimal: true });
        expect(result).not.toContain('The CLUE document consists of one or more rows');
        expect(result).not.toContain('This tile contains the following Markdown text content');
        expect(result).toContain('```text');
        expect(result).toContain('Hello World');
      });

      it('should handle includeModel option', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'Hello World'
              }
            }
          }
        };

        const result = documentSummarizer(content, { includeModel: true });
        expect(result).toContain('Hello World');
        // The includeModel option only works for unknown tile types, not for handled ones
        // Let's test with an unknown tile type
        const unknownContent = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'UnknownType',
                someProperty: 'some value'
              }
            }
          }
        };

        const unknownResult = documentSummarizer(unknownContent, { includeModel: true });
        expect(unknownResult).toContain('"model":{"id":"tile1"');
      });

      it('should handle both minimal and includeModel options', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'Hello World'
              }
            }
          }
        };

        const result = documentSummarizer(content, { minimal: true, includeModel: true });
        expect(result).not.toContain('The CLUE document consists of one or more rows');
        expect(result).toContain('```text');
        expect(result).toContain('Hello World');
        // includeModel only works for unknown tile types
        expect(result).not.toContain('"model":{"id":"tile1"');
      });

      it('should handle minimal option with correct heading levels', () => {
        const content = {
          rowOrder: ['row1', 'row2'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            },
            row2: {
              tiles: [{ tileId: 'tile2' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'First row content'
              }
            },
            tile2: {
              id: 'tile2',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'Second row content'
              }
            }
          }
        };

        const result = documentSummarizer(content, { minimal: true });

        // In minimal mode, row headings should be omitted
        expect(result).not.toContain('Row 1');
        expect(result).not.toContain('Row 2');

        // But tile headings should be present at level 2 (tileWithoutSection)
        expect(result).toContain('## Tile 1');
        expect(result).toContain('## Tile 2');

        // Content should still be there
        expect(result).toContain('First row content');
        expect(result).toContain('Second row content');
      });

      it('should handle minimal option with sections and correct heading levels', () => {
        const content = {
          rowOrder: ['header1', 'row1', 'header2', 'row2'],
          rowMap: {
            header1: {
              isSectionHeader: true,
              sectionId: 'section1'
            },
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            },
            header2: {
              isSectionHeader: true,
              sectionId: 'section2'
            },
            row2: {
              tiles: [{ tileId: 'tile2' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'Section 1 content'
              }
            },
            tile2: {
              id: 'tile2',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'Section 2 content'
              }
            }
          }
        };

        const result = documentSummarizer(content, { minimal: true });

        // In minimal mode with sections:
        // - Section headings should be at level 2
        // - Row headings should be omitted
        // - Tile headings should be at level 3
        expect(result).toContain('# CLUE Document Summary');
        expect(result).toContain('## Section 1');
        expect(result).toContain('## Section 2');
        expect(result).not.toContain('Row 1');
        expect(result).not.toContain('Row 2');
        expect(result).toContain('### Tile 1');
        expect(result).toContain('### Tile 2');

        // Content should still be there
        expect(result).toContain('Section 1 content');
        expect(result).toContain('Section 2 content');
      });
    });

    describe('error handling', () => {
      it('should handle invalid JSON content gracefully', () => {
        const content = 'invalid json';

        expect(() => documentSummarizer(content, {})).toThrow('Failed to parse content in aiSummarizer');
      });

      it('should handle slate parsing errors gracefully', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'slate',
                text: 'invalid slate json'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('invalid slate json');
        // When slate parsing fails, it falls back to treating it as markdown
        expect(result).toContain('Markdown text content');
      });

      it('should handle tile description generation errors gracefully', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'UnknownType',
                // This will cause an error in generateTileDescription
                circular: null
              }
            }
          }
        };

        // Mock the generateTileDescription to throw an error
        const originalGenerateTileDescription = require('./generate-tile-description').generateTileDescription;
        jest.spyOn(require('./generate-tile-description'), 'generateTileDescription').mockImplementation(() => {
          throw new Error('Test error');
        });

        const result = documentSummarizer(content, {});
        expect(result).toContain('An error occurred while generating the description');

        // Restore the original function
        jest.restoreAllMocks();
      });
    });

    describe('complex document structures', () => {
      it('should handle document with multiple sections and rows', () => {
        const content = {
          rowOrder: ['header1', 'row1', 'row2', 'header2', 'row3'],
          rowMap: {
            header1: {
              isSectionHeader: true,
              sectionId: 'section1'
            },
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            },
            row2: {
              tiles: [{ tileId: 'tile2' }],
              isSectionHeader: false
            },
            header2: {
              isSectionHeader: true,
              sectionId: 'section2'
            },
            row3: {
              tiles: [{ tileId: 'tile3' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'Section 1, Row 1'
              }
            },
            tile2: {
              id: 'tile2',
              content: {
                type: 'Image'
              }
            },
            tile3: {
              id: 'tile3',
              content: {
                type: 'Table'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('The CLUE document consists of one or more sections');
        expect(result).toContain('Section 1, Row 1');
        expect(result).toContain('This tile contains a static image');
        expect(result).toContain('This tile contains a table');
      });

      it('should handle document with mixed tile types in same row', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }, { tileId: 'tile2' }],
              isSectionHeader: false
            }
          },
          tileMap: {
            tile1: {
              id: 'tile1',
              content: {
                type: 'Text',
                format: 'markdown',
                text: 'Text tile'
              }
            },
            tile2: {
              id: 'tile2',
              content: {
                type: 'Drawing'
              }
            }
          }
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('Text tile');
        expect(result).toContain('This tile contains a drawing');
      });
    });

    describe('edge cases', () => {
      it('should handle rows with no tiles', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [],
              isSectionHeader: false
            }
          },
          tileMap: {}
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('The CLUE document consists of one or more rows');
      });

      it('should handle missing tileMap', () => {
        const content = {
          rowOrder: ['row1'],
          rowMap: {
            row1: {
              tiles: [{ tileId: 'tile1' }],
              isSectionHeader: false
            }
          }
          // Missing tileMap
        };

        const result = documentSummarizer(content, {});
        // When tileMap is missing, the normalize function can't find tiles, so it's treated as empty
        expect(result).toContain('This is an empty CLUE document with no content');
      });

      it('should handle missing rowMap', () => {
        const content = {
          rowOrder: ['row1']
          // Missing rowMap
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('This is an empty CLUE document with no content');
      });

      it('should handle empty rowOrder', () => {
        const content = {
          rowOrder: [],
          rowMap: {},
          tileMap: {}
        };

        const result = documentSummarizer(content, {});
        expect(result).toContain('This is an empty CLUE document with no content');
      });
    });
  });

  describe("tile ids", () => {
    const content = {
      rowOrder: ["row1"],
      rowMap: { row1: { id: "row1", tiles: [{ tileId: "tileAAA" }] } },
      tileMap: {
        tileAAA: { id: "tileAAA", title: "My Notes", content: { type: "Text", format: "markdown", text: "hello" } }
      }
    };

    it("names each tile's id beneath its heading", () => {
      const result = documentSummarizer(content, {});
      expect(result).toContain("### Tile 1");
      expect(result).toContain("This tile's id is `tileAAA`.");
    });

    it("keeps the id out of the heading itself", () => {
      const result = documentSummarizer(content, {});
      expect(result).toMatch(/### Tile 1 \(My Notes\)\n/);
    });
  });
});

describe('documentSummarizerWithDrawings', () => {
  describe('drawing tile handling', () => {
    it('should handle drawing tiles with SVG rendering', () => {
      const content = {
        rowOrder: ['row1'],
        rowMap: {
          row1: {
            tiles: [{ tileId: 'tile1' }],
            isSectionHeader: false
          }
        },
        tileMap: {
          tile1: {
            id: 'tile1',
            content: {
              type: 'Drawing',
              objects: [
                {
                  type: 'rectangle',
                  x: 10,
                  y: 20,
                  width: 100,
                  height: 50,
                  fill: 'blue',
                  stroke: 'black',
                  strokeWidth: 2,
                  strokeDashArray: 'solid'
                }
              ]
            }
          }
        }
      };

      const result = documentSummarizerWithDrawings(content, {});

      // Should contain the enhanced drawing description
      expect(result).toContain('This tile contains a drawing. The drawing is rendered below in an svg code fence:');
      expect(result).toContain('```svg');
      expect(result).toContain('</svg>');

      // Should contain SVG content
      expect(result).toContain('<svg>');
      expect(result).toContain('<rect ');
      expect(result).toContain('</svg>');
    });

    it('should handle drawing tiles with multiple objects', () => {
      const content = {
        rowOrder: ['row1'],
        rowMap: {
          row1: {
            tiles: [{ tileId: 'tile1' }],
            isSectionHeader: false
          }
        },
        tileMap: {
          tile1: {
            id: 'tile1',
            content: {
              type: 'Drawing',
              objects: [
                {
                  type: 'ellipse',
                  x: 50,
                  y: 50,
                  rx: 25,
                  ry: 25,
                  fill: 'red',
                  stroke: 'black',
                  strokeWidth: 1,
                  strokeDashArray: 'solid'
                },
                {
                  type: 'vector',
                  x: 0,
                  y: 0,
                  dx: 100,
                  dy: 100,
                  stroke: 'black',
                  strokeWidth: 2,
                  strokeDashArray: 'solid'
                }
              ]
            }
          }
        }
      };

      const result = documentSummarizerWithDrawings(content, {});

      expect(result).toContain('This tile contains a drawing. The drawing is rendered below in an svg code fence:');
      expect(result).toContain('```svg');

      // Should contain SVG content for multiple objects
      expect(result).toContain('<svg>');
      expect(result).toContain('<ellipse ');
      expect(result).toContain('<line ');
      expect(result).toContain('</svg>');
    });

    it('should handle empty drawing tiles', () => {
      const content = {
        rowOrder: ['row1'],
        rowMap: {
          row1: {
            tiles: [{ tileId: 'tile1' }],
            isSectionHeader: false
          }
        },
        tileMap: {
          tile1: {
            id: 'tile1',
            content: {
              type: 'Drawing',
              objects: []
            }
          }
        }
      };

      const result = documentSummarizerWithDrawings(content, {});

      expect(result).toContain('This tile contains a drawing. The drawing is rendered below in an svg code fence:');
      expect(result).toContain('```svg');
      expect(result).toContain('<svg></svg>');
    });

    it('should preserve other tile types unchanged', () => {
      const content = {
        rowOrder: ['row1'],
        rowMap: {
          row1: {
            tiles: [{ tileId: 'tile1' }],
            isSectionHeader: false
          }
        },
        tileMap: {
          tile1: {
            id: 'tile1',
            content: {
              type: 'Text',
              format: 'markdown',
              text: 'Hello World'
            }
          }
        }
      };

      const result = documentSummarizerWithDrawings(content, {});

      // Text tiles should work the same as in regular documentSummarizer
      expect(result).toContain('Hello World');
      expect(result).toContain('This tile contains the following Markdown text content');
      expect(result).not.toContain('This tile contains a drawing');
    });

    it('should work with custom tile handlers', () => {
      const content = {
        rowOrder: ['row1'],
        rowMap: {
          row1: {
            tiles: [{ tileId: 'tile1' }],
            isSectionHeader: false
          }
        },
        tileMap: {
          tile1: {
            id: 'tile1',
            content: {
              type: 'Drawing',
              objects: [
                {
                  type: 'rectangle',
                  x: 10,
                  y: 20,
                  width: 100,
                  height: 50,
                  fill: 'white',
                  stroke: 'black',
                  strokeWidth: 1,
                  strokeDashArray: 'solid'
                }
              ]
            }
          }
        }
      };

      // Custom tile handler that overrides the drawing handler
      const customDrawingHandler: TileHandler = ({ tile }: TileHandlerParams) => {
        if (tile.model.content.type !== 'Drawing') return undefined;
        return 'Custom drawing description';
      };

      const result = documentSummarizerWithDrawings(content, {
        tileHandlers: [customDrawingHandler, ...defaultTileHandlers]
      });

      // Should use custom handler instead of enhanced drawing handler
      expect(result).toContain('Custom drawing description');
      expect(result).not.toContain('This tile contains a drawing. The drawing is rendered below in an svg code fence:');
    });

    it('does not apply a custom tile handler to a question tile\'s own prompt', () => {
      const content = {
        rowOrder: ['row1'],
        rowMap: { row1: { tiles: [{ tileId: 'q1' }], isSectionHeader: false } },
        tileMap: {
          q1: {
            id: 'q1',
            content: {
              type: 'Question',
              rowOrder: ['promptRow'],
              rowMap: { promptRow: { tiles: [{ tileId: 'prompt' }] } }
            }
          },
          prompt: {
            id: 'prompt',
            content: {
              type: 'Drawing',
              objects: [{ id: 'r1', type: 'rectangle', x: 0, y: 0, width: 10, height: 5 }]
            }
          }
        }
      };

      const customDrawingHandler: TileHandler = ({ tile }: TileHandlerParams) => {
        if (tile.model.content.type !== 'Drawing') return undefined;
        return 'Custom drawing description';
      };

      const result = documentSummarizerWithDrawings(content, {
        tileHandlers: [customDrawingHandler, ...defaultTileHandlers]
      });

      // A question's prompt is always summarized the plain default way, regardless of what tile
      // handlers the caller asked for elsewhere in the document.
      expect(result).not.toContain('Custom drawing description');
      expect(result).toContain('| r1 | rectangle |');
    });

    it('still passes the caller\'s imageFilenames option through to a question tile\'s own prompt', () => {
      const content = {
        rowOrder: ['row1'],
        rowMap: { row1: { tiles: [{ tileId: 'q1' }], isSectionHeader: false } },
        tileMap: {
          q1: {
            id: 'q1',
            content: {
              type: 'Question',
              rowOrder: ['promptRow'],
              rowMap: { promptRow: { tiles: [{ tileId: 'prompt' }] } }
            }
          },
          prompt: {
            id: 'prompt',
            content: {
              type: 'Image',
              url: 'https://example.com/images/diagram.png'
            }
          }
        }
      };

      const result = documentSummarizerWithDrawings(content, { imageFilenames: true });

      // Unlike tileHandlers above, imageFilenames doesn't change how a tile is described -- it
      // only decides whether an image tile names its file instead of going silent -- so it should
      // still reach the prompt even though tileHandlers does not.
      expect(result).toContain('(image: diagram.png)');
    });

    it('should handle complex document structures with drawings', () => {
      const content = {
        rowOrder: ['header1', 'row1', 'row2'],
        rowMap: {
          header1: {
            isSectionHeader: true,
            sectionId: 'section1'
          },
          row1: {
            tiles: [{ tileId: 'tile1' }],
            isSectionHeader: false
          },
          row2: {
            tiles: [{ tileId: 'tile2' }],
            isSectionHeader: false
          }
        },
        tileMap: {
          tile1: {
            id: 'tile1',
            content: {
              type: 'Drawing',
              objects: [
                {
                  type: 'ellipse',
                  x: 50,
                  y: 50,
                  rx: 25,
                  ry: 25,
                  fill: 'yellow',
                  stroke: 'black',
                  strokeWidth: 1,
                  strokeDashArray: 'solid'
                }
              ]
            }
          },
          tile2: {
            id: 'tile2',
            content: {
              type: 'Text',
              format: 'markdown',
              text: 'Text content'
            }
          }
        }
      };

      const result = documentSummarizerWithDrawings(content, {});

      // Should handle both drawing and text tiles
      expect(result).toContain('This tile contains a drawing. The drawing is rendered below in an svg code fence:');
      expect(result).toContain('Text content');
      expect(result).toContain('This tile contains the following Markdown text content');

      // Should maintain proper document structure
      expect(result).toContain('# CLUE Document Summary');
      expect(result).toContain('## Section 1');
      expect(result).toContain('### Row 1');
      expect(result).toContain('### Row 2');
    });
  });

  describe('options handling', () => {
    it('should respect minimal option with drawings', () => {
      const content = {
        rowOrder: ['row1'],
        rowMap: {
          row1: {
            tiles: [{ tileId: 'tile1' }],
            isSectionHeader: false
          }
        },
        tileMap: {
          tile1: {
            id: 'tile1',
            content: {
              type: 'Drawing',
              objects: [
                {
                  type: 'rectangle',
                  x: 10,
                  y: 20,
                  width: 100,
                  height: 50,
                  fill: 'white',
                  stroke: 'black',
                  strokeWidth: 1,
                  strokeDashArray: 'solid'
                }
              ]
            }
          }
        }
      };

      const result = documentSummarizerWithDrawings(content, { minimal: true });

      // In minimal mode, should still render SVG but with reduced boilerplate
      expect(result).toContain('This tile contains a drawing. The drawing is rendered below in an svg code fence:');
      expect(result).toContain('```svg');
      expect(result).toContain('<svg>');
      expect(result).toContain('</svg>');

      // Should not contain the full document structure explanation
      expect(result).not.toContain('The CLUE document consists of one or more rows');
    });

    it('should respect includeModel option with drawings', () => {
      const content = {
        rowOrder: ['row1'],
        rowMap: {
          row1: {
            tiles: [{ tileId: 'tile1' }],
            isSectionHeader: false
          }
        },
        tileMap: {
          tile1: {
            id: 'tile1',
            content: {
              type: 'Drawing',
              objects: []
            }
          }
        }
      };

      const result = documentSummarizerWithDrawings(content, { includeModel: true });

      // Should include the drawing description and SVG
      expect(result).toContain('This tile contains a drawing. The drawing is rendered below in an svg code fence:');
      expect(result).toContain('```svg');
      expect(result).toContain('<svg></svg>');

      // includeModel only affects unknown tile types, not handled ones
      expect(result).not.toContain('"model":{"id":"tile1"');
    });
  });
});

describe('normalize', () => {
  const withVariables = (variables: any[]) => ({
    rowOrder: [], rowMap: {}, tileMap: {},
    sharedModelMap: {
      'sm-vars': {
        sharedModel: { type: 'SharedVariables', id: 'sm-vars', variables },
        tiles: ['tile-sim-1', 'tile-df-1'],
      },
    },
  });

  // A variable's labels are what say it is an input read from a named sensor, or an output driving
  // a named device. Without them a variable is a number with a name, and nothing downstream can
  // tell the EMG reading a program consumes from the gripper position it controls.
  it('keeps the labels that say what a variable is for', () => {
    const { normalizedModel } = normalize(withVariables([
      { id: 'v-emg', name: 'emg_key', displayName: 'EMG', unit: 'mV', value: 37,
        labels: ['input', 'sensor:emg-reading', 'decimalPlaces:0'] },
    ]) as any);
    expect(normalizedModel.variables[0]).toMatchObject({
      id: 'v-emg', displayName: 'EMG', unit: 'mV', value: 37,
      labels: ['input', 'sensor:emg-reading', 'decimalPlaces:0'],
    });
  });

  // A diagram's arrows are its variables' inputs, so they have to survive normalization.
  it('keeps a variable\'s inputs, dropping empty entries', () => {
    const { normalizedModel } = normalize(withVariables([
      { id: 'v-a', name: 'a' }, { id: 'v-b', name: 'b', inputs: ['v-a', null] }
    ]) as any);
    expect(normalizedModel.variables[1].inputs).toEqual(['v-a']);
  });

  it('ignores inputs that are not a list', () => {
    const { normalizedModel } = normalize(withVariables([{ id: 'v-a', name: 'a', inputs: {} }]) as any);
    expect(normalizedModel.variables[0].inputs).toBeUndefined();
  });

  it('leaves labels undefined for a variable that carries none', () => {
    const { normalizedModel } = normalize(withVariables([
      { id: 'v-mode', name: 'simulation_mode_key', displayName: 'Simulation Mode', value: 0 },
    ]) as any);
    expect(normalizedModel.variables[0].labels).toBeUndefined();
  });

  // "39" means nothing without "mV". The unit is authored on the attribute and is the difference
  // between a number and a measurement, so dropping it silently makes a dataset less readable than
  // the table the student is looking at.
  it('keeps the unit an attribute is measured in', () => {
    const content = {
      rowOrder: [], rowMap: {}, tileMap: {},
      sharedModelMap: {
        'sm-data': {
          sharedModel: {
            type: 'SharedDataSet', id: 'sm-data',
            dataSet: {
              id: 'ds-1', name: 'Program 1',
              attributes: [
                { id: 'ATTRx', name: 'time', units: 's', values: ['0', '1'] },
                { id: 'ATTRn', name: 'label', values: ['a', 'b'] },
              ],
              cases: [{ __id__: 'c1' }, { __id__: 'c2' }],
            },
          },
          tiles: ['tile-df-1'],
        },
      },
    };
    const { normalizedModel } = normalize(content as any);
    expect(normalizedModel.dataSets[0].attributes[0]).toMatchObject({ name: 'time', units: 's' });
    // Absent rather than empty, so "no unit authored" is not reported as a unit.
    expect(normalizedModel.dataSets[0].attributes[1].units).toBeUndefined();
  });

  // A shared model that cannot be read should cost the reader that model and no more. Nothing
  // guards the caller, so a throw here loses the whole document's summary — every tile with it.
  it('skips a dataset entry with no dataSet rather than throwing', () => {
    const content = {
      rowOrder: [], rowMap: {}, tileMap: {},
      sharedModelMap: {
        'sm-broken': { sharedModel: { type: 'SharedDataSet', id: 'sm-broken' }, tiles: ['t1'] },
      },
    };
    expect(() => normalize(content as any)).not.toThrow();
    expect(normalize(content as any).normalizedModel.dataSets).toEqual([]);
  });

  // Variables arrive as one flat list across every shared model, so without the owning model a
  // consumer cannot tell which variables belong together — and datasets already carry exactly this
  // linkage, so its absence here was an asymmetry rather than a decision.
  it('records which shared model a variable came from and which tiles reference it', () => {
    const { normalizedModel } = normalize(withVariables([
      { id: 'v-emg', displayName: 'EMG', value: 37 },
    ]) as any);
    expect(normalizedModel.variables[0]).toMatchObject({
      id: 'v-emg',
      sharedModelId: 'sm-vars',
      tileIds: ['tile-sim-1', 'tile-df-1'],
    });
  });
});

// normalize() is tolerant of a malformed shared model in four places, and the policy is the same
// in each: a shared model we cannot read costs the reader that model, never the whole document
// summary. Each place is pinned here, along with providerId, which is reported as "" rather than
// undefined so it matches its non-optional type.
describe('normalize tolerates a malformed shared model', () => {
  const withSharedModel = (sharedModel: any, tiles?: any) => ({
    rowOrder: [], rowMap: {}, tileMap: {},
    sharedModelMap: { 'sm-1': { sharedModel, ...(tiles === undefined ? {} : { tiles }) } },
  });

  it('treats a dataset with no cases array as having no cases', () => {
    const content = withSharedModel({
      type: 'SharedDataSet', id: 'sm-1',
      dataSet: { id: 'ds', name: 'D', attributes: [{ id: 'a', name: 'a', values: ['1'] }] },
    }, ['t1']);
    const { normalizedModel } = normalize(content as any);
    expect(normalizedModel.dataSets[0].numCases).toBe(0);
    expect(normalizedModel.dataSets[0].data).toEqual([]);
  });

  it('treats a dataset entry with no tiles list as referenced by no tiles', () => {
    const content = withSharedModel({
      type: 'SharedDataSet', id: 'sm-1',
      dataSet: { id: 'ds', name: 'D', attributes: [], cases: [] },
    }, undefined);
    const { normalizedModel } = normalize(content as any);
    expect(normalizedModel.dataSets[0].tileIds).toEqual([]);
  });

  it('treats a variables model with no variables list as carrying none', () => {
    const content = withSharedModel({ type: 'SharedVariables', id: 'sm-1' }, ['t1']);
    expect(() => normalize(content as any)).not.toThrow();
    expect(normalize(content as any).normalizedModel.variables).toEqual([]);
  });

  it('treats a variables entry with no tiles list as referenced by no tiles', () => {
    const content = withSharedModel(
      { type: 'SharedVariables', id: 'sm-1', variables: [{ id: 'v' }] }, undefined);
    const { normalizedModel } = normalize(content as any);
    expect(normalizedModel.variables[0].tileIds).toEqual([]);
  });

  // NormalizedDataSet.providerId is typed non-optional, but a dataset that names no provider used
  // to produce undefined at runtime. A consumer that only tests truthiness cannot tell, but one
  // comparing to undefined can.
  it('reports no provider as an empty string rather than undefined', () => {
    const content = withSharedModel({
      type: 'SharedDataSet', id: 'sm-1',
      dataSet: { id: 'ds', name: 'D', attributes: [], cases: [] },
    }, ['t1']);
    expect(normalize(content as any).normalizedModel.dataSets[0].providerId).toBe('');
  });

  // SharedModelMapEntry.dataSet.name is optional -- an unnamed curriculum dataset is real (see
  // curriculum-summarizer.test.ts) -- so a caller must be able to construct one typed as
  // SharedModelMapEntry, with no name, and have it type-check rather than needing `as any` to
  // route around a type that claims a name always exists.
  it('accepts a SharedDataSet with no name, typed as SharedModelMapEntry rather than cast through any', () => {
    const sharedModel: SharedModelMapEntry['sharedModel'] = {
      type: 'SharedDataSet', id: 'sm-1', providerId: 't1',
      dataSet: { id: 'ds', attributes: [], cases: [] },
    };
    const content = withSharedModel(sharedModel, ['t1']);
    expect(normalize(content as any).normalizedModel.dataSets[0].name).toBeUndefined();
  });
});

describe("normalize with annotations", () => {
  const contentWithSparrow = {
    rowOrder: ["row1"],
    rowMap: { row1: { id: "row1", tiles: [{ tileId: "tile1" }] } },
    tileMap: { tile1: { id: "tile1", content: { type: "Table" } } },
    annotations: {
      ann1: {
        id: "ann1",
        text: "+10",
        sourceObject: { tileId: "tile1", objectId: "cell:{c1}:{a1}", objectType: "cell" },
        targetObject: { tileId: "tile1", objectId: "cell:{c2}:{a1}", objectType: "cell" },
        type: "arrowAnnotation"
      }
    }
  };

  it("collects the document's annotations", () => {
    const { normalizedModel } = normalize(contentWithSparrow);
    expect(normalizedModel.annotations).toEqual([{
      id: "ann1",
      text: "+10",
      sourceObject: { tileId: "tile1", objectId: "cell:{c1}:{a1}", objectType: "cell" },
      targetObject: { tileId: "tile1", objectId: "cell:{c2}:{a1}", objectType: "cell" }
    }]);
  });

  // Authored curriculum exports annotations as an array; a runtime document stores them as an MST
  // map. Both reach this code, so both have to normalize to the same list.
  it("collects annotations stored as an array", () => {
    const { normalizedModel } = normalize({
      ...contentWithSparrow,
      annotations: Object.values(contentWithSparrow.annotations)
    });
    expect(normalizedModel.annotations).toHaveLength(1);
  });

  it("collects no annotations from a document that has none", () => {
    const { normalizedModel } = normalize({ ...contentWithSparrow, annotations: undefined });
    expect(normalizedModel.annotations).toEqual([]);
  });

  // A cell endpoint names a case by id; only the case order says which row that is.
  it("keeps data set case ids in row order", () => {
    const { normalizedModel } = normalize({
      ...contentWithSparrow,
      sharedModelMap: {
        sm1: {
          sharedModel: {
            type: "SharedDataSet",
            id: "sm1",
            dataSet: {
              id: "ds1",
              name: "Trip",
              attributes: [{ id: "a1", name: "distance", values: ["10", "20"] }],
              cases: [{ __id__: "c1" }, { __id__: "c2" }]
            }
          },
          tiles: ["tile1"]
        }
      }
    });
    expect(normalizedModel.dataSets[0].caseIds).toEqual(["c1", "c2"]);
  });
});

describe("documentSummarizer with sparrows", () => {
  const document = {
    rowOrder: ["row1"],
    rowMap: { row1: { id: "row1", tiles: [{ tileId: "tile1" }] } },
    tileMap: { tile1: { id: "tile1", content: { type: "Expression", latexStr: "x+1" } } },
    annotations: {
      ann1: {
        id: "ann1",
        text: "+10",
        sourceObject: { tileId: "tile1", objectId: "o1" },
        targetObject: { tileId: "tile1", objectId: "o2" },
        type: "arrowAnnotation"
      }
    }
  };

  it("puts the Sparrows section before the end of the summary", () => {
    const result = documentSummarizer(document, {});
    expect(result).toContain("## Sparrows");
    expect(result.indexOf("## Sparrows")).toBeLessThan(result.indexOf("End of CLUE Document Summary"));
  });

  it("writes no Sparrows section for a document with no annotations", () => {
    const result = documentSummarizer({ ...document, annotations: {} }, {});
    expect(result).not.toContain("Sparrows");
  });

  it("keeps the sparrows under minimal", () => {
    const result = documentSummarizer(document, { minimal: true });
    expect(result).toContain("digraph sparrows {");
  });

  // A document whose tiles are all gone still has its annotations. The count has to survive, even
  // when nothing can be drawn.
  it("reports sparrows left in an otherwise empty document", () => {
    const result = documentSummarizer({ annotations: document.annotations }, {});
    expect(result).toContain("This document has 1 sparrow.");
    expect(result).toContain("One is not shown");
  });
});

describe("documentSummarizer with flowchart, diagram and variable chip tiles", () => {
  const chipText = JSON.stringify({ object: "value", document: { children: [{ type: "paragraph", children: [
    { text: "See " }, { type: "m2s-variable", reference: "v-f", children: [{ text: "" }] }
  ] }] } });
  const content = {
    rowOrder: ["r1", "r2"],
    rowMap: {
      r1: { id: "r1", tiles: [{ tileId: "f1" }, { tileId: "t1" }] },
      r2: { id: "r2", tiles: [{ tileId: "q1" }] }
    },
    tileMap: {
      f1: { id: "f1", content: { type: "Flowchart",
        nodes: { n1: { id: "n1", shape: "rectangle", text: "Start" } }, wires: {} } },
      t1: { id: "t1", content: { type: "Text", format: "slate", text: chipText } },
      q1: { id: "q1", content: { type: "Question", questionId: "qid", rowOrder: ["qr1", "qr2"], rowMap: {
        qr1: { id: "qr1", tiles: [{ tileId: "qp" }] },
        qr2: { id: "qr2", tiles: [{ tileId: "d1" }] }
      } } },
      qp: { id: "qp", content: { type: "Text", text: "Model the force." } },
      d1: { id: "d1", content: { type: "Diagram", root: { nodes: {
        n1: { id: "n1", variable: "v-m" }, n2: { id: "n2", variable: "v-f" }
      } } } }
    },
    sharedModelMap: {
      vars: { sharedModel: { type: "SharedVariables", id: "vars", variables: [
        { id: "v-m", name: "mass", value: 2, unit: "kg" },
        { id: "v-f", name: "force", value: 10, unit: "N", expression: "mass * 3", inputs: ["v-m"] }
      ] }, tiles: ["d1", "t1"] }
    }
  };

  const summary = documentSummarizer(content, {});

  it("summarizes a flowchart with its own handler", () => {
    expect(summary).toContain('"n1" [shape="box", label="Start"];');
  });

  it("gives a diagram inside a question its variables and arrows", () => {
    expect(summary).toContain('"v-f" [name="force", expression="mass * 3"];');
    expect(summary).toContain('"v-m" -> "v-f";');
  });

  it("names a text tile's variable chip", () => {
    expect(summary).toContain("See [variable force (v-f)]");
  });

  it("leaves a computed variable's stored value and unit out of the Shared Variables table", () => {
    expect(summary).toContain("| v-m | mass |  |  |  | 2 | kg |");
    expect(summary).toContain("| v-f | force |  |  | mass * 3 |  |  |");
  });

  it("passes variables to the tiles in a document with sections, and to a question's prompt", () => {
    const { rowMap, tileMap } = content;
    const sectioned = documentSummarizer({
      ...content,
      rowOrder: ["s1", "r1", "s2", "r2"],
      rowMap: {
        ...rowMap,
        s1: { id: "s1", isSectionHeader: true, sectionId: "first" },
        s2: { id: "s2", isSectionHeader: true, sectionId: "second" }
      },
      tileMap: { ...tileMap, qp: { ...tileMap.t1, id: "qp" } }
    }, {});
    expect(sectioned).toContain("Section 2 (second)");
    expect(sectioned.match(/See \[variable force \(v-f\)\]/g)).toHaveLength(2);
    expect(sectioned).toContain('"v-f" [name="force", expression="mass * 3"];');
  });

  it("describes a tile generically when its handler throws, keeping the other tiles", () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const f1 = { id: "f1", content: { type: "Flowchart", nodes: { n1: null }, wires: {} } };
    const result = documentSummarizer({ ...content, tileMap: { ...content.tileMap, f1 } }, {});
    expect(result).toContain("This tile contains flowchart content.");
    expect(result).toContain("See [variable force (v-f)]");
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
