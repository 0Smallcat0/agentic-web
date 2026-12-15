// The coded tool bundle of the coded_tool fixture. It runs in the runtime's sandbox worker,
// which allows no imports and no network.

/**
 * Estimates how long a pickup order takes from the number of pizzas, with no outside data.
 */
export class WaitEstimate {
  /**
   * Minutes for the first pizza.
   */
  static BASE_MINUTES = 15;

  /**
   * Minutes for each pizza after the first.
   */
  static EACH_MINUTES = 4;

  /**
   * Work out the wait.
   *
   * :param args: The tool's arguments, with pizzas.
   * :param slyData: Private context, unused.
   * :return: The number of pizzas and the minutes.
   */
  invoke(args, slyData) {
    const pizzas = Math.max(1, Math.floor(Number(args.pizzas) || 1));
    return {
      pizzas: pizzas,
      minutes: WaitEstimate.BASE_MINUTES + (pizzas - 1) * WaitEstimate.EACH_MINUTES,
    };
  }
}
