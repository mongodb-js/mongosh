import { expect } from 'chai';
import { StringDecoder } from 'string_decoder';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { LineByLineInput } from './line-by-line-input';

describe('LineByLineInput', function () {
  let stdinMock: NodeJS.ReadStream;
  let decoder: StringDecoder;
  let forwardedChunks: string[];
  let lineByLineInput: LineByLineInput;

  beforeEach(function () {
    stdinMock = new EventEmitter() as NodeJS.ReadStream;
    stdinMock.isPaused = (): boolean => false;
    decoder = new StringDecoder();
    forwardedChunks = [];
    lineByLineInput = new LineByLineInput(stdinMock);
    lineByLineInput.start();
    lineByLineInput.on('data', (chunk) => {
      const decoded = decoder.write(chunk);
      if (decoded) {
        forwardedChunks.push(decoded);
      }
    });
  });

  context('when block on newline is enabled (default)', function () {
    it('does not forward characters after newline', function () {
      stdinMock.emit('data', Buffer.from('ab\nc'));
      expect(forwardedChunks).to.deep.equal(['ab', '\n']);
    });

    it('forwards CTRL-C anyway and as soon as is received', function () {
      stdinMock.emit('data', Buffer.from('\n\u0003'));
      expect(forwardedChunks).to.contain('\u0003');
    });

    it('forwards CTRL-D anyway and as soon as is received', function () {
      stdinMock.emit('data', Buffer.from('\n\u0004'));
      expect(forwardedChunks).to.contain('\u0004');
    });

    it('unblocks on nextline', function () {
      stdinMock.emit('data', Buffer.from('ab\nc'));
      lineByLineInput.nextLine();
      expect(forwardedChunks).to.deep.equal(['ab', '\n', 'c']);
    });

    it('groups \\r\\n together', function () {
      stdinMock.emit('data', Buffer.from('ab\r\nc'));
      lineByLineInput.nextLine();
      expect(forwardedChunks).to.deep.equal(['ab', '\r\n', 'c']);
    });
  });

  context('when block on newline is disabled', function () {
    it('does forwards all the characters', function () {
      lineByLineInput.disableBlockOnNewline();
      stdinMock.emit('data', Buffer.from('ab\nc'));
      expect(forwardedChunks).to.deep.equal(['ab\nc']);
    });
  });

  context('when block on newline is disabled and re-enabled', function () {
    it('does forwards all the characters', function () {
      lineByLineInput.disableBlockOnNewline();
      lineByLineInput.enableBlockOnNewLine();
      stdinMock.emit('data', Buffer.from('ab\nc'));
      expect(forwardedChunks).to.deep.equal(['ab', '\n']);
    });
  });

  context(
    'when a data listener calls nextLine() itself after Ctrl+C',
    function () {
      it('does not emit data while already emitting data', function () {
        let dataCalls = 0;
        let insideDataCalls = 0;
        lineByLineInput.on('data', () => {
          expect(insideDataCalls).to.equal(0);
          insideDataCalls++;
          if (dataCalls++ === 0) {
            lineByLineInput.nextLine();
          }
          insideDataCalls--;
        });
        stdinMock.emit('data', Buffer.from('foo\n\u0003'));
        expect(dataCalls).to.equal(3);
        expect(forwardedChunks).to.deep.equal(['\u0003', 'foo', '\n']);
      });
    }
  );

  context('when the proxy is paused', function () {
    it('holds input until resume', function () {
      lineByLineInput.pause();
      stdinMock.emit('data', Buffer.from('ab\nc'));
      expect(forwardedChunks).to.deep.equal([]);
      lineByLineInput.resume();
      expect(forwardedChunks).to.deep.equal(['ab', '\n']);
      lineByLineInput.nextLine();
      expect(forwardedChunks).to.deep.equal(['ab', '\n', 'c']);
    });
  });

  context('when the queued text passes the limit', function () {
    it('pauses the original stream and resumes it once the queue drains', async function () {
      let paused = false;
      stdinMock.pause = () => {
        paused = true;
        return stdinMock;
      };
      stdinMock.resume = () => {
        paused = false;
        return stdinMock;
      };
      lineByLineInput.close();
      lineByLineInput = new LineByLineInput(stdinMock, { queueLimit: 4 });
      lineByLineInput.start();
      lineByLineInput.on('data', (chunk: string | Buffer) => {
        const decoded = decoder.write(chunk);
        if (decoded) {
          forwardedChunks.push(decoded);
        }
      });
      // on('data') starts the stream on a later turn.
      await new Promise((resolve) => setImmediate(resolve));

      stdinMock.emit('data', Buffer.from('x\n'));
      expect(paused).to.equal(false);
      stdinMock.emit('data', Buffer.from('yyyyy'));
      expect(paused).to.equal(true);

      lineByLineInput.nextLine();
      expect(paused).to.equal(false);
      expect(forwardedChunks.join('')).to.include('y');
    });
  });

  context('when nothing reads the proxy', function () {
    it('stops pushing once push() asks for backpressure, and drains once read', async function () {
      // A small queue limit keeps the test fast: once input stays queued,
      // regular characters are appended to one string, which gets slow.
      const queueLimit = 64 * 1024;
      const stdin = new PassThrough();
      const proxy = new LineByLineInput(stdin as unknown as NodeJS.ReadStream, {
        queueLimit,
      });
      proxy.start();

      const chunk = Buffer.alloc(16 * 1024, 'a');
      const total = 4 * 1024 * 1024;
      for (let written = 0; written < total; written += chunk.length) {
        stdin.write(chunk);
      }

      // Without backpressure kept across flushes, every chunk ends up in
      // the proxy's own buffer and stdin is never paused.
      expect(stdin.isPaused()).to.equal(true);
      expect(stdin.readableLength).to.be.greaterThan(0);

      let received = 0;
      proxy.on('data', (data: Buffer | string) => {
        received += data.length;
      });
      const deadline = Date.now() + 20000;
      while (received < total && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(received).to.equal(total);
      expect(stdin.isPaused()).to.equal(false);
      expect(stdin.readableLength).to.equal(0);
    });
  });

  context('when close() is called', function () {
    it('removes the stdin listeners and drops queued input', function () {
      expect(stdinMock.listenerCount('data')).to.equal(1);
      expect(stdinMock.listenerCount('end')).to.equal(1);

      lineByLineInput.close();
      stdinMock.emit('data', Buffer.from('ab\n'));
      stdinMock.emit('end');

      expect(forwardedChunks).to.deep.equal([]);
      expect(stdinMock.listenerCount('data')).to.equal(0);
      expect(stdinMock.listenerCount('end')).to.equal(0);
    });
  });
});
