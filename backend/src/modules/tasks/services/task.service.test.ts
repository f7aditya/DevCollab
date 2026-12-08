import { TaskService } from "./task.service";
import { TaskRepository } from "../repositories/task.repository";

jest.mock("../repositories/task.repository", () => ({
  TaskRepository: {
    findById: jest.fn(),
    updateByIdForProject: jest.fn(),
  },
}));

describe("TaskService.reorderTasks", () => {
  it("does not update a task from another project into the requested project room", async () => {
    (TaskRepository.findById as jest.Mock).mockResolvedValue({
      projectId: { toString: () => "project-one" },
    });

    await expect(
      TaskService.reorderTasks("project-two", [
        { id: "task-one", status: "TODO", order: 0 },
      ]),
    ).rejects.toThrow("Task does not belong to this project");
    expect(TaskRepository.updateByIdForProject).not.toHaveBeenCalled();
  });
});
