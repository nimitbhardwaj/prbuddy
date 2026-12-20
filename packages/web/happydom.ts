import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register();

// happy-dom has no canvas; the diff view measures text with one.
HTMLCanvasElement.prototype.getContext = (() => ({
  font: '',
  measureText: (t: string) => ({ width: t.length * 7 }),
})) as never;

// Like current Chrome: scroll methods return a Promise (an effect that returns it crashes React on unmount).
Element.prototype.scrollIntoView = () => Promise.resolve() as never;
